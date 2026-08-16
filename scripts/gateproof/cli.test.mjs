import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runGateProof } from './cli.mjs';
import { fingerprintSourceSet } from './contract.mjs';
import { MUTATIONS } from './mutations.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const COPY_PATHS = [
  'recipes/gateproof.card.md',
  'recipes/gateproof.md',
  'recipes/contracts/role-scorer-gates.v1.json',
  'scripts/gateproof/audit.mjs',
  'scripts/gateproof/cases.mjs',
  'scripts/gateproof/cli.mjs',
  'scripts/gateproof/contract.mjs',
  'scripts/gateproof/fixtures/missing-timeline.json',
  'scripts/gateproof/fixtures/named-cases.json',
  'scripts/gateproof/invariants.mjs',
  'scripts/gateproof/mutations.mjs',
  'scripts/gateproof/worker.mjs',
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

function installForgedWorker(root, result) {
  const response = JSON.stringify({ protocolVersion: 1, result });
  fs.writeFileSync(
    path.join(root, 'scripts/gateproof/worker.mjs'),
    `import process from 'node:process';\nprocess.stdout.write(${JSON.stringify(response)});\n`,
  );
}

function installRawWorker(root, source) {
  fs.writeFileSync(path.join(root, 'scripts/gateproof/worker.mjs'), source);
}

function mutateWorkerResult(root, statement) {
  const workerPath = path.join(root, 'scripts/gateproof/worker.mjs');
  const source = fs.readFileSync(workerPath, 'utf8');
  const marker = '    result = await runGateProofWorkerRequest(request);';
  const mutated = source.replace(marker, `${marker}\n    ${statement}`);
  assert.notEqual(mutated, source, 'test setup must mutate the worker result');
  fs.writeFileSync(workerPath, mutated);
}

function updateContract(root, mutate) {
  const contractPath = path.join(root, 'recipes/contracts/role-scorer-gates.v1.json');
  const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
  mutate(contract);
  fs.writeFileSync(contractPath, `${JSON.stringify(contract, null, 2)}\n`);
}

function makeAuditDirs(root) {
  const logsDir = path.join(root, 'logs');
  const reportsDir = path.join(root, 'reports/generated');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });
  return { logsDir, reportsDir };
}

function repositoryTreeManifest(root) {
  const entries = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute);
      const stat = fs.lstatSync(absolute, { bigint: true });
      const common = {
        path: relative,
        mode: Number(stat.mode & 0o7777n),
        size: stat.size.toString(),
        mtime_ns: stat.mtimeNs.toString(),
      };
      if (entry.isDirectory()) {
        entries.push({ ...common, type: 'directory' });
        visit(absolute);
      } else if (entry.isFile()) {
        entries.push({
          ...common,
          type: 'file',
          sha256: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'),
        });
      } else if (entry.isSymbolicLink()) {
        entries.push({ ...common, type: 'symlink', target: fs.readlinkSync(absolute) });
      } else {
        entries.push({ ...common, type: 'other' });
      }
    }
  }
  visit(root);
  return entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
}

function makeOutputDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-cli-output-'));
  const logsDir = path.join(root, 'logs');
  const reportsDir = path.join(root, 'reports');
  fs.mkdirSync(logsDir);
  fs.mkdirSync(reportsDir);
  return { root, logsDir, reportsDir };
}

function runFreshApi(root, options) {
  const moduleUrl = pathToFileURL(path.join(root, 'scripts/gateproof/cli.mjs')).href;
  const source = [
    `const { runGateProof } = await import(${JSON.stringify(moduleUrl)});`,
    `const result = await runGateProof(${JSON.stringify(options)});`,
    'process.stdout.write(JSON.stringify(result));',
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  return JSON.parse(child.stdout);
}

function assertBoundedStdout(stdout, maximumLines) {
  const lines = stdout.trim().split('\n');
  assert.ok(lines.length <= maximumLines, `stdout has ${lines.length} lines; expected at most ${maximumLines}`);
  assert.doesNotMatch(stdout, /\b(?:safe|certified)\b/i);
}

test('--check exits 0, reports bounded relation evidence, and leaves the complete repository tree byte-identical', () => {
  const root = makeRepositoryCopy();
  try {
    const before = repositoryTreeManifest(root);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--check'], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /Contract version: 1\.1\.0/);
    assert.match(result.stdout, /Production fingerprint: [a-f0-9]{12}/);
    for (let rule = 1; rule <= 10; rule += 1) assert.match(result.stdout, new RegExp(`G${rule}: \\d+ observations`));
    assert.match(result.stdout, /Snapshot classification: 7 observations \(0 violated\)/);
    assert.match(result.stdout, /No declared contract violation was observed over this recorded run domain\./);
    assertBoundedStdout(result.stdout, 17);
    assert.deepEqual(repositoryTreeManifest(root), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('exact Apply-threshold misclassification exits 3 through the separate snapshot domain', async () => {
  const output = makeOutputDirs();
  const wrongThresholdAdapter = ({ roles, profile }) => ({
    roles: scoreRoles(roles, profile).map((scored) => (
      scored.role_id === 'snapshot-apply-threshold-at'
        ? { ...scored, machine_recommendation: 'Consider', recommendation: 'Consider' }
        : scored
    )),
  });
  wrongThresholdAdapter.adapter_id = 'test-wrong-apply-threshold';
  try {
    const result = await runGateProof({
      mode: 'check',
      root: REPOSITORY_ROOT,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
      adapter: wrongThresholdAdapter,
    });

    assert.equal(result.exitCode, 3);
    assert.equal(result.stopCondition, 'CONTRACT_VIOLATION');
    assert.deepEqual(result.evaluation.snapshot_classification.violated.members, ['SNAPSHOT:apply-threshold:at']);
    assert.match(result.stdout, /Snapshot classification: 7 observations \(1 violated\)/);
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
  } finally {
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('parent rejects a coherent seven-member worker forge of normative snapshot semantics', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    mutateWorkerResult(
      root,
      "const forged = result.evaluation.snapshot_classification.observations.find((item) => item.snapshot_id === 'SNAPSHOT:consider-floor:below'); forged.expected_composite = 0.9; forged.observed_composite = 0.9; forged.expected_machine_recommendation = 'Apply'; forged.observed_machine_recommendation = 'Apply';",
    );
    const result = await runGateProof({
      mode: 'check',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });

    assert.equal(result.exitCode, 6);
    assert.equal(result.stopCondition, 'HARNESS_ERROR');
    assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n');
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('parent rejects coherent one-of-one and six-of-six worker snapshot domains without publication', async () => {
  for (const size of [1, 6]) {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      mutateWorkerResult(
        root,
        `result.evaluation.snapshot_classification.observations = result.evaluation.snapshot_classification.observations.slice(0, ${size}); result.evaluation.snapshot_classification.held = { numerator: ${size}, denominator: ${size}, members: result.evaluation.snapshot_classification.observations.map((item) => item.snapshot_id) }; result.evaluation.snapshot_classification.violated = { numerator: 0, denominator: ${size}, members: [] }; result.stdout = result.stdout.replace('Snapshot classification: 7 observations', 'Snapshot classification: ${size} observations');`,
      );
      const result = await runGateProof({
        mode: 'check',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });

      assert.equal(result.exitCode, 6, `${size}/${size}`);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', `${size}/${size}`);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', `${size}/${size}`);
      assert.doesNotMatch(result.stdout, /No declared contract violation/, `${size}/${size}`);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], `${size}/${size}`);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], `${size}/${size}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
  }
});

test('check mode rejects undeclared file creation and modification anywhere in the repository tree', async () => {
  const probes = [
    ['undeclared file', "fs.writeFileSync(request.root + '/undeclared-worker-probe.tmp', 'synthetic probe');"],
    [
      'undeclared modification',
      "fs.appendFileSync(request.root + '/scripts/gateproof/fixtures/missing-timeline.json', ' ');",
    ],
  ];

  for (const [label, statement] of probes) {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      mutateWorkerResult(root, statement);
      const result = await runGateProof({
        mode: 'check',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(result.exitCode, 6, label);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', label);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', label);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], label);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], label);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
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

test('parent rejects the exact forged protocol-v1 worker result in check and audit modes', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    installForgedWorker(root, {
      exitCode: 0,
      stopCondition: 'HARNESS_ERROR',
      stdout: 'The scorer is safe.\n',
    });

    for (const mode of ['check', 'audit']) {
      const result = await runGateProof({
        mode,
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(result.exitCode, 6, mode);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', mode);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', mode);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], mode);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], mode);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('parent rejects incomplete, unknown, contradictory, or unsafe check worker results and writes', async () => {
  const cases = [
    ['missing execution context', 'delete result.executionContext;'],
    ['unknown key', 'result.unapproved = true;'],
    ['wrong mode', "result.mode = 'audit';"],
    ['wrong timestamp', "result.timestamp = '2026-08-16T00:00:00.000Z';"],
    ['wrong contract fingerprint', "result.contractFingerprint = '0'.repeat(64);"],
    ['source mismatch', "result.sourceSets.production.fingerprint = '0'.repeat(64);"],
    ['source changed after evaluation', "fs.appendFileSync(request.root + '/scripts/gateproof/cases.mjs', '\\n// forged post-result change\\n');"],
    ['contract changed after evaluation', "fs.appendFileSync(request.root + '/recipes/contracts/role-scorer-gates.v1.json', ' ');"],
    ['exit/stop contradiction', "result.stopCondition = 'HARNESS_ERROR';"],
    ['evaluation contradiction', "result.evaluation.observations[0].status = 'violated';"],
    ['snapshot summary contradiction', "result.evaluation.snapshot_classification.observations[0].status = 'violated';"],
    ['unknown snapshot member with self-consistent summary', "result.evaluation.snapshot_classification.observations[0].snapshot_id = 'SNAPSHOT:unknown'; result.evaluation.snapshot_classification.held.members[0] = 'SNAPSHOT:unknown';"],
    ['unknown nested evaluation key', 'result.evaluation.observations[0].unapproved = true;'],
    ['extra conclusion', "result.stdout += 'The scorer is safe.\\n';"],
    ['check evidence path', "result.evidencePaths = { jsonPath: request.logsDir + '/forged.json' };"],
    ['check write', "fs.writeFileSync(request.logsDir + '/forged.json', '{}');"],
  ];

  for (const [label, statement] of cases) {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      mutateWorkerResult(root, statement);
      const result = await runGateProof({
        mode: 'check',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(result.exitCode, 6, label);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', label);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', label);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], label);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], label);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
  }
});

test('worker crash, malformed JSON, protocol-version mismatch, and stderr remain HARNESS_ERROR', async () => {
  const cases = [
    ['crash', "import process from 'node:process';\nprocess.exit(9);\n"],
    ['malformed JSON', "import process from 'node:process';\nprocess.stdout.write('{');\n"],
    ['version mismatch', "import process from 'node:process';\nprocess.stdout.write(JSON.stringify({ protocolVersion: 2, result: {} }));\n"],
    ['stderr', "import process from 'node:process';\nprocess.stderr.write('worker diagnostic');\nprocess.stdout.write(JSON.stringify({ protocolVersion: 1, result: {} }));\n"],
  ];

  for (const [label, source] of cases) {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      installRawWorker(root, source);
      const result = await runGateProof({
        mode: 'check',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(result.exitCode, 6, label);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', label);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', label);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], label);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], label);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
  }
});

test('parent rejects escaped, duplicate, missing, or corrupt audit evidence results without accepting a pair', async () => {
  const cases = [
    ['escaped JSON path', "result.evidencePaths.jsonPath = request.logsDir + '/../escaped.json';"],
    ['duplicate evidence path', 'result.evidencePaths.markdownPath = result.evidencePaths.jsonPath;'],
    ['missing evidence path', 'delete result.evidencePaths.markdownPath;'],
    ['wrong envelope mode', "result.envelope.command_mode = 'check';"],
    ['unknown result key', 'result.unapproved = true;'],
    ['corrupt stored JSON', "fs.writeFileSync(result.evidencePaths.jsonPath, '{');"],
    [
      'mutation result contradicts evidence',
      "result.mutationResults[0].state = 'survived'; result.stdout = result.stdout.replace('gate-as-vote: killed', 'gate-as-vote: survived');",
    ],
    ['evaluation contradicts evidence', "result.evaluation.observations[0].case_id += '-forged';"],
    ['snapshot evaluation contradicts evidence', "result.evaluation.snapshot_classification.observations.find((item) => item.snapshot_id === 'SNAPSHOT:apply-threshold:at').observed_machine_recommendation = 'Consider';"],
    [
      'unknown stored envelope key',
      "result.envelope.unapproved = true; fs.writeFileSync(result.evidencePaths.jsonPath, JSON.stringify(result.envelope, null, 2) + '\\n');",
    ],
  ];

  for (const [label, statement] of cases) {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      mutateWorkerResult(root, statement);
      const result = await runGateProof({
        mode: 'audit',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(result.exitCode, 6, label);
      assert.equal(result.stopCondition, 'HARNESS_ERROR', label);
      assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n', label);
      assert.deepEqual(fs.readdirSync(output.logsDir), [], label);
      assert.deepEqual(fs.readdirSync(output.reportsDir), [], label);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
  }
});

test('parent rejects an unknown environment key in an otherwise agreeing worker evidence pair', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    mutateWorkerResult(root, [
      'result.envelope.environment.unapproved = true;',
      "fs.writeFileSync(result.evidencePaths.jsonPath, JSON.stringify(result.envelope, null, 2) + '\\n');",
    ].join(' '));
    const result = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });
    assert.equal(result.exitCode, 6);
    assert.equal(result.stopCondition, 'HARNESS_ERROR');
    assert.equal(result.stdout, 'Stop condition: HARNESS_ERROR\n');
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('final stdout validation fails before publication and a clean retry can publish', async () => {
  const root = makeRepositoryCopy();
  const unsafeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-safe-path-probe-'));
  const unsafeLogsDir = path.join(unsafeRoot, 'logs');
  const unsafeReportsDir = path.join(unsafeRoot, 'reports');
  const retry = makeOutputDirs();
  fs.mkdirSync(unsafeLogsDir);
  fs.mkdirSync(unsafeReportsDir);
  try {
    const failed = await runGateProof({
      mode: 'audit',
      root,
      logsDir: unsafeLogsDir,
      reportsDir: unsafeReportsDir,
      now: FIXED_NOW,
    });
    assert.equal(failed.exitCode, 6);
    assert.equal(failed.stopCondition, 'HARNESS_ERROR');
    assert.deepEqual(fs.readdirSync(unsafeLogsDir), []);
    assert.deepEqual(fs.readdirSync(unsafeReportsDir), []);

    const successfulRetry = await runGateProof({
      mode: 'audit',
      root,
      logsDir: retry.logsDir,
      reportsDir: retry.reportsDir,
      now: FIXED_NOW,
    });
    assert.equal(successfulRetry.exitCode, 0);
    assert.deepEqual(fs.readdirSync(retry.logsDir), [path.basename(successfulRetry.evidencePaths.jsonPath)]);
    assert.deepEqual(fs.readdirSync(retry.reportsDir), [path.basename(successfulRetry.evidencePaths.markdownPath)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(unsafeRoot, { recursive: true, force: true });
    fs.rmSync(retry.root, { recursive: true, force: true });
  }
});

test('a staging cleanup exception returns exit 6 before publication and the same run retries cleanly', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  let cleanedStagingRoot;
  let cleanupCalls = 0;
  const cleanupThenFail = (stagingRoot) => {
    cleanedStagingRoot = stagingRoot;
    cleanupCalls += 1;
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    const error = new Error('injected staging cleanup failure');
    error.code = 'EIO';
    throw error;
  };
  try {
    const failed = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
      stagingCleanup: cleanupThenFail,
    });
    assert.equal(failed.exitCode, 6);
    assert.equal(failed.stopCondition, 'HARNESS_ERROR');
    assert.equal(failed.stdout, 'Stop condition: HARNESS_ERROR\n');
    assert.equal(cleanupCalls, 1);
    assert.ok(cleanedStagingRoot);
    assert.equal(fs.existsSync(cleanedStagingRoot), false);
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);

    const successfulRetry = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });
    assert.equal(successfulRetry.exitCode, 0);
    assert.deepEqual(fs.readdirSync(output.logsDir), [path.basename(successfulRetry.evidencePaths.jsonPath)]);
    assert.deepEqual(fs.readdirSync(output.reportsDir), [path.basename(successfulRetry.evidencePaths.markdownPath)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('malformed contract exits 2 without evidence output', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const contractPath = path.join(root, 'recipes/contracts/role-scorer-gates.v1.json');
    const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
    contract.unapproved_key = true;
    fs.writeFileSync(contractPath, `${JSON.stringify(contract)}\n`);

    const result = await runGateProof({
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

test('an injected production violation exits 3 and is unavailable from CLI arguments', async () => {
  const root = makeRepositoryCopy();
  try {
    const result = await runGateProof({ mode: 'check', root, adapter: violatingAdapter, now: FIXED_NOW });
    assert.equal(result.exitCode, 3);
    assert.equal(result.stopCondition, 'CONTRACT_VIOLATION');
    assert.ok(result.evaluation.violations.length > 0);
    assert.equal(result.executionContext, 'injected-test-harness');
    assert.match(result.stdout, /Execution context: injected-test-harness/);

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

test('an injected declared mutation survivor exits 4', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const mutationSet = MUTATIONS.map((mutation) => (
      mutation.id === 'gate-as-vote' ? { ...mutation, adapter: productionAdapter } : mutation
    ));
    const result = await runGateProof({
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
    assert.equal(result.executionContext, 'injected-test-harness');
    assert.equal(result.envelope.options.execution_context, 'injected-test-harness');
    assert.match(fs.readFileSync(result.evidencePaths.markdownPath, 'utf8'), /injected-test-harness/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('a linked recipe version mismatch exits 5 before evaluation', async () => {
  const root = makeRepositoryCopy();
  try {
    const recipePath = path.join(root, 'recipes/gateproof.md');
    fs.writeFileSync(
      recipePath,
      fs.readFileSync(recipePath, 'utf8').replace('contract_version: 1.1.0', 'contract_version: 9.0.0'),
    );
    const result = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stopCondition, 'CONTRACT_DRIFT');
    assert.deepEqual(result.drift.mismatches.map((item) => item.path), [
      'linked_artifacts.recipe.contract_version',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function rewriteLinkedArtifact(artifactPath, transform) {
  fs.writeFileSync(artifactPath, transform(fs.readFileSync(artifactPath, 'utf8')));
}

const INVALID_LINKED_ARTIFACTS = [
  ['missing recipe', 'recipes/gateproof.md', (artifactPath) => fs.unlinkSync(artifactPath)],
  ['missing card', 'recipes/gateproof.card.md', (artifactPath) => fs.unlinkSync(artifactPath)],
  ['no opening frontmatter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.slice(4));
  }],
  ['no closing frontmatter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n\n#'));
  }],
  ['missing contract version', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('contract_version: 1.1.0\n', ''));
  }],
  ['blank contract version', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('contract_version: 1.1.0', 'contract_version:'));
  }],
  ['duplicate contract version', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace(
      'contract_version: 1.1.0',
      'contract_version: 1.1.0\ncontract_version: 9.0.0',
    ));
  }],
  ['body-only contract version', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source
      .replace('contract_version: 1.1.0\n', '')
      .replace('\n---\n\n#', '\n---\n\ncontract_version: 1.1.0\n\n#'));
  }],
  ['malformed frontmatter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'status DRAFT'));
  }],
  ['unknown lifecycle key', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'surprise: value\nstatus: DRAFT'));
  }],
  ['duplicate lifecycle key', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('todos_open: 0', 'todos_open: 0\ntodos_open: 1'));
  }],
  ['indented lifecycle key', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', ' last_gate: null'));
  }],
  ['indented frontmatter comment', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', ' # comment\nstatus: DRAFT'));
  }],
  ['nested lifecycle value', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate:\n  child: value'));
  }],
  ['unclosed quoted scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: "sample-run'));
  }],
  ['malformed quoted scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: "bad\\q"'));
  }],
  ['exact status bracket', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'status: ['));
  }],
  ['flow sequence scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: [sample]'));
  }],
  ['flow mapping scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: {sample: run}'));
  }],
  ['flow comma scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('attestation: null', 'attestation: first, second'));
  }],
  ['literal block scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: |'));
  }],
  ['folded block scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: >'));
  }],
  ['tagged scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: !thing value'));
  }],
  ['anchored scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: &gate value'));
  }],
  ['alias scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: *gate'));
  }],
  ['YAML directive', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', '%YAML 1.2\nstatus: DRAFT'));
  }],
  ['control character', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'status: DRAFT\u0007'));
  }],
  ['format character', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'status: DRAFT\u200B'));
  }],
  ['format character in comment', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', '# unsafe\u200B\nstatus: DRAFT'));
  }],
  ['line separator hidden unknown key', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace(
      'status: DRAFT',
      '# comment\u2028surprise: value\nstatus: DRAFT',
    ));
  }],
  ['paragraph separator hidden unknown key', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace(
      'status: DRAFT',
      '# comment\u2029surprise: value\nstatus: DRAFT',
    ));
  }],
  ['post-frontmatter inline scalar marker', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n--- body text\n\n#'));
  }],
  ['post-frontmatter flow collection marker', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n--- [a]\n\n#'));
  }],
  ['post-frontmatter tab content marker', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n...\tbody\n\n#'));
  }],
  ['post-frontmatter comment marker', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n--- # next document\n\n#'));
  }],
  ['post-frontmatter end marker', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n...\n\n#'));
  }],
  ['extra document delimiter', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n---\n\n#'));
  }],
  ['commented extra document delimiter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n--- # next document\n\n#'));
  }],
  ['tab-commented start delimiter', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n---\t# next document\n\n#'));
  }],
  ['tab-commented end delimiter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n...\t#\n\n#'));
  }],
  ['comment-hidden extra document delimiter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n# comment\n---\n\n#'));
  }],
  ['line separator hidden delimiter', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n\u2028---\n\n#'));
  }],
  ['paragraph separator hidden delimiter', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n\u2029...\n\n#'));
  }],
  ['document end marker', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('\n---\n\n#', '\n---\n...\n\n#'));
  }],
  ['invalid lifecycle status', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('status: DRAFT', 'status: READY'));
  }],
  ['negative todos', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('todos_open: 0', 'todos_open: -1'));
  }],
  ['fractional todos', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('todos_open: 0', 'todos_open: 1.5'));
  }],
  ['boolean gate scalar', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: true'));
  }],
  ['numeric gate scalar', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('last_gate: null', 'last_gate: 123'));
  }],
  ['invalid recipe semver', 'recipes/gateproof.card.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('recipe_version: 0.1.0', 'recipe_version: 01.1.0'));
  }],
  ['invalid contract semver', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('contract_version: 1.1.0', 'contract_version: latest'));
  }],
  ['version mismatch', 'recipes/gateproof.md', (artifactPath) => {
    rewriteLinkedArtifact(artifactPath, (source) => source.replace('contract_version: 1.1.0', 'contract_version: 9.0.0'));
  }],
];

for (const [label, relativePath, mutate] of INVALID_LINKED_ARTIFACTS) {
  test(`${label} is contract drift in API and process modes without audit publication`, async () => {
    const root = makeRepositoryCopy();
    const output = makeOutputDirs();
    try {
      mutate(path.join(root, relativePath));

      const check = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
      assert.equal(check.exitCode, 5);
      assert.equal(check.stopCondition, 'CONTRACT_DRIFT');
      assert.doesNotMatch(check.stdout, /No declared contract violation/);

      const audit = await runGateProof({
        mode: 'audit',
        root,
        logsDir: output.logsDir,
        reportsDir: output.reportsDir,
        now: FIXED_NOW,
      });
      assert.equal(audit.exitCode, 5);
      assert.equal(audit.stopCondition, 'CONTRACT_DRIFT');
      assert.doesNotMatch(audit.stdout, /No declared contract violation/);
      assert.deepEqual(fs.readdirSync(output.logsDir), []);
      assert.deepEqual(fs.readdirSync(output.reportsDir), []);

      for (const mode of ['--check', '--audit']) {
        const processResult = spawnSync(
          process.execPath,
          [path.join(root, 'scripts/gateproof/cli.mjs'), mode],
          { cwd: root, encoding: 'utf8' },
        );
        assert.equal(processResult.status, 5, `${label} ${mode}: ${processResult.stderr}`);
        assert.equal(processResult.stderr, '');
        assert.equal(processResult.stdout, 'Stop condition: CONTRACT_DRIFT\n');
      }
      assert.equal(fs.existsSync(path.join(root, 'logs')), false);
      assert.equal(fs.existsSync(path.join(root, 'reports/generated')), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(output.root, { recursive: true, force: true });
    }
  });
}

test('an audit output collision exits 6 and preserves the first pair byte-for-byte', async () => {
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
    const first = await runGateProof(options);
    assert.equal(first.exitCode, 0);
    const json = fs.readFileSync(first.evidencePaths.jsonPath);
    const markdown = fs.readFileSync(first.evidencePaths.markdownPath);

    const collision = await runGateProof(options);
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

test('unsupported or mismatched contract rules exit 2 through API and process CLI', async () => {
  const invalidRuleSets = [
    ['unknown G11', (contract) => {
      contract.rules.push({ id: 'G11', evidence_level: 'book-backed', relation: 'unknown-relation' });
    }],
    ['missing G10', (contract) => {
      contract.rules = contract.rules.filter((rule) => rule.id !== 'G10');
    }],
    ['duplicate G1', (contract) => {
      contract.rules.push(structuredClone(contract.rules.find((rule) => rule.id === 'G1')));
    }],
    ['mismatched G1 relation', (contract) => {
      contract.rules.find((rule) => rule.id === 'G1').relation = 'every-role-must-apply';
    }],
    ['liveness points at timeline', (contract) => {
      contract.required_gates.liveness.path = 'timeline.factor';
    }],
    ['liveness range expands above one', (contract) => {
      contract.required_gates.liveness.max = 2;
    }],
    ['G5 evidence is relabeled', (contract) => {
      contract.rules.find((rule) => rule.id === 'G5').evidence_level = 'book-backed';
    }],
    ['allowed source registry is missing a label', (contract) => {
      contract.allowed_sources.pop();
    }],
    ['allowed source registry duplicates a label', (contract) => {
      contract.allowed_sources.push('record');
    }],
    ['allowed source registry changes a label', (contract) => {
      contract.allowed_sources[0] = 'archive';
    }],
    ['allowed source registry changes order', (contract) => {
      contract.allowed_sources.reverse();
    }],
    ['recommendation registry changes order values', (contract) => {
      contract.recommendation_order = { Skip: 1, Consider: 2, Apply: 3 };
    }],
  ];

  for (const [label, mutate] of invalidRuleSets) {
    const root = makeRepositoryCopy();
    try {
      updateContract(root, mutate);
      const api = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
      assert.equal(api.exitCode, 2, label);
      assert.equal(api.stopCondition, 'INVALID_INPUT', label);
      assert.doesNotMatch(api.stdout, /No declared contract violation/, label);

      const processResult = spawnSync(
        process.execPath,
        [path.join(root, 'scripts/gateproof/cli.mjs'), '--check'],
        { cwd: root, encoding: 'utf8' },
      );
      assert.equal(processResult.status, 2, label);
      assert.equal(processResult.stderr, '', label);
      assert.equal(processResult.stdout, 'Stop condition: INVALID_INPUT\n', label);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('runGateProof returns INVALID_INPUT for null/non-object options and invalid roots', async () => {
  const invalidOptions = [null, 7, 'check', []];
  for (const options of invalidOptions) {
    const result = await runGateProof(options);
    assert.equal(result.exitCode, 2, `options: ${JSON.stringify(options)}`);
    assert.equal(result.stopCondition, 'INVALID_INPUT');
    assert.equal(result.stdout, 'Stop condition: INVALID_INPUT\n');
  }

  for (const root of [null, 7, '   ']) {
    const result = await runGateProof({ mode: 'check', root });
    assert.equal(result.exitCode, 2, `root: ${JSON.stringify(root)}`);
    assert.equal(result.stopCondition, 'INVALID_INPUT');
    assert.equal(result.stdout, 'Stop condition: INVALID_INPUT\n');
  }
});

test('raw output paths reject line breaks, Unicode format controls, NUL, blanks, and unsafe length', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  const invalidPaths = [
    ['newline', `${output.logsDir}\nforged`],
    ['carriage return', `${output.logsDir}\rforged`],
    ['right-to-left override', `${output.logsDir}\u202Eforged`],
    ['zero-width space', `${output.logsDir}\u200Bforged`],
    ['NUL', `${output.logsDir}\0forged`],
    ['blank', '   '],
    ['unsafe length', `/${'x'.repeat(4097)}`],
  ];
  try {
    for (const [label, invalidPath] of invalidPaths) {
      for (const target of ['logsDir', 'reportsDir']) {
        const result = await runGateProof({
          mode: 'check',
          root,
          logsDir: target === 'logsDir' ? invalidPath : output.logsDir,
          reportsDir: target === 'reportsDir' ? invalidPath : output.reportsDir,
          now: FIXED_NOW,
        });
        assert.equal(result.exitCode, 2, `${label} ${target}`);
        assert.equal(result.stopCondition, 'INVALID_INPUT', `${label} ${target}`);
        assert.equal(result.stdout, 'Stop condition: INVALID_INPUT\n', `${label} ${target}`);
      }
    }
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('partial declared mutation coverage exits 4 and process, JSON, Markdown, and stdout agree', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const result = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
      mutationSet: MUTATIONS.slice(0, -1),
    });
    assert.equal(result.exitCode, 4);
    assert.equal(result.stopCondition, 'MUTATION_SURVIVED');
    assert.equal(result.envelope.exit_code, 4);
    assert.equal(result.envelope.outcome.status, 'failed');
    assert.ok(result.envelope.outcome.failure_reasons.includes('INCOMPLETE_MUTATION_COVERAGE'));
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    assert.match(result.stdout, /Stop condition: MUTATION_SURVIVED/);
    const stored = JSON.parse(fs.readFileSync(result.evidencePaths.jsonPath, 'utf8'));
    const markdown = fs.readFileSync(result.evidencePaths.markdownPath, 'utf8');
    assert.equal(stored.exit_code, 4);
    assert.match(markdown, /Stop condition: `MUTATION_SURVIVED` \(exit 4\)/);
    assert.doesNotMatch(markdown, /No declared contract violation/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('copied-root partial mutation catalog exits 4 at the process boundary', () => {
  const root = makeRepositoryCopy();
  try {
    makeAuditDirs(root);
    const cliPath = path.join(root, 'scripts/gateproof/cli.mjs');
    const source = fs.readFileSync(cliPath, 'utf8');
    const incomplete = source.replace(
      '    const activeMutationSet = mutationSet ?? runtime.mutations.createMutations(contract);',
      '    const activeMutationSet = (mutationSet ?? runtime.mutations.createMutations(contract)).slice(0, -1);',
    );
    assert.notEqual(incomplete, source, 'test setup must remove one declared mutation');
    fs.writeFileSync(cliPath, incomplete);

    const result = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--audit'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(result.status, 4, result.stderr);
    assert.match(result.stdout, /Stop condition: MUTATION_SURVIVED/);
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    const jsonPath = path.join(root, 'logs', fs.readdirSync(path.join(root, 'logs'))[0]);
    const markdownPath = path.join(root, 'reports/generated', fs.readdirSync(path.join(root, 'reports/generated'))[0]);
    const stored = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const markdown = fs.readFileSync(markdownPath, 'utf8');
    assert.equal(stored.exit_code, 4);
    assert.equal(stored.outcome.status, 'failed');
    assert.match(markdown, /Stop condition: `MUTATION_SURVIVED` \(exit 4\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runGateProof executes and fingerprints the supplied root scorer exactly like its process CLI', async () => {
  const root = makeRepositoryCopy();
  try {
    const scorerPath = path.join(root, 'scripts/score/role-scorer-core.mjs');
    const source = fs.readFileSync(scorerPath, 'utf8');
    const faulty = source.replace(
      '  const composite = voteSum * gateProduct;',
      '  const composite = voteSum + gateProduct;',
    );
    assert.notEqual(faulty, source, 'test setup must alter the copied scorer');
    fs.writeFileSync(scorerPath, faulty);

    const api = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
    const processResult = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--check'], {
      cwd: root,
      encoding: 'utf8',
    });
    const expectedFingerprint = fingerprintSourceSet(root, [
      'scripts/gateproof/cli.mjs',
      'scripts/score/role-scorer-core.mjs',
    ]).fingerprint;

    assert.equal(api.exitCode, 3);
    assert.equal(processResult.status, 3, processResult.stderr);
    assert.equal(api.sourceSets.production.fingerprint, expectedFingerprint);
    assert.match(api.stdout, new RegExp(`Production fingerprint: ${expectedFingerprint.slice(0, 12)}`));
    assert.match(processResult.stdout, new RegExp(`Production fingerprint: ${expectedFingerprint.slice(0, 12)}`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('default-worker audit preserves a production CONTRACT_VIOLATION as an agreeing failed pair', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const scorerPath = path.join(root, 'scripts/score/role-scorer-core.mjs');
    const source = fs.readFileSync(scorerPath, 'utf8');
    const faulty = source.replace(
      '  const composite = voteSum * gateProduct;',
      '  const composite = voteSum + gateProduct;',
    );
    assert.notEqual(faulty, source, 'test setup must alter the copied scorer');
    fs.writeFileSync(scorerPath, faulty);

    const result = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });

    assert.equal(result.exitCode, 3);
    assert.equal(result.stopCondition, 'CONTRACT_VIOLATION');
    assert.equal(result.envelope.exit_code, 3);
    assert.equal(result.envelope.outcome.status, 'failed');
    assert.match(result.stdout, /Stop condition: CONTRACT_VIOLATION/);
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    assert.deepEqual(fs.readdirSync(output.logsDir), [path.basename(result.evidencePaths.jsonPath)]);
    assert.deepEqual(fs.readdirSync(output.reportsDir), [path.basename(result.evidencePaths.markdownPath)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('a now callback that replaces the scorer exits 6 without clean output or evidence files', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const scorerPath = path.join(root, 'scripts/score/role-scorer-core.mjs');
    const source = fs.readFileSync(scorerPath, 'utf8');
    const faulty = source.replace(
      '  const composite = voteSum * gateProduct;',
      '  const composite = voteSum + gateProduct;',
    );
    assert.notEqual(faulty, source, 'test setup must alter the copied scorer');

    const result = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: () => {
        fs.writeFileSync(scorerPath, faulty);
        return FIXED_NOW;
      },
    });

    assert.equal(result.exitCode, 6);
    assert.equal(result.stopCondition, 'HARNESS_ERROR');
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('a post-load adapter source mutation exits 6 without clean output or evidence files', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  let mutated = false;
  try {
    const mutationPath = path.join(root, 'scripts/gateproof/mutations.mjs');
    const mutatingAdapter = (input) => {
      if (!mutated) {
        fs.appendFileSync(mutationPath, '\n// synthetic post-load mutation probe\n');
        mutated = true;
      }
      return productionAdapter(input);
    };
    mutatingAdapter.adapter_id = 'post-load-source-mutation-probe';

    const result = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
      adapter: mutatingAdapter,
    });

    assert.equal(result.exitCode, 6);
    assert.equal(result.stopCondition, 'HARNESS_ERROR');
    assert.doesNotMatch(result.stdout, /No declared contract violation/);
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('default-root API executes the default-root fingerprinted production source', async () => {
  const result = await runGateProof({ mode: 'check', now: FIXED_NOW });
  const expected = fingerprintSourceSet(REPOSITORY_ROOT, [
    'scripts/gateproof/cli.mjs',
    'scripts/score/role-scorer-core.mjs',
  ]).fingerprint;
  assert.equal(result.exitCode, 0);
  assert.equal(result.executionContext, 'default-production-worker');
  assert.equal(result.sourceSets.production.fingerprint, expected);
});

test('same-parent runs never reuse a transitive contract module after its bytes change', async () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const contractModulePath = path.join(root, 'scripts/gateproof/contract.mjs');
    const original = fs.readFileSync(contractModulePath, 'utf8');
    const first = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
    assert.equal(first.exitCode, 0);

    const brokenCanonicalJson = original.replace(
      '  if (isPlainObject(value)) {\n    return `{${Object.keys(value)',
      "  if (isPlainObject(value)) {\n    if (Object.hasOwn(value, 'role_id')) fail('synthetic transitive canonicalJson change');\n    return `{${Object.keys(value)",
    );
    assert.notEqual(brokenCanonicalJson, original, 'test setup must change transitive canonicalJson behavior');
    fs.writeFileSync(contractModulePath, brokenCanonicalJson);

    const secondCheck = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
    const freshProcess = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--check'], {
      cwd: root,
      encoding: 'utf8',
    });
    const secondAudit = await runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });
    assert.equal(secondCheck.exitCode, freshProcess.status, freshProcess.stderr);
    assert.notEqual(secondCheck.exitCode, 0);
    assert.equal(secondAudit.exitCode, freshProcess.status);
    assert.doesNotMatch(secondAudit.stdout, /No declared contract violation/);
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);

    const validChangedSource = original.replace(
      "  return Buffer.compare(Buffer.from(String(left), 'utf8'), Buffer.from(String(right), 'utf8'));",
      "  return Buffer.compare(Buffer.from(String(right), 'utf8'), Buffer.from(String(left), 'utf8'));",
    );
    assert.notEqual(validChangedSource, original, 'test setup must make a valid transitive implementation change');
    fs.writeFileSync(contractModulePath, validChangedSource);

    const restoredChanged = await runGateProof({ mode: 'check', root, now: FIXED_NOW });
    const freshChanged = runFreshApi(root, { mode: 'check', root, now: FIXED_NOW.toISOString() });
    assert.equal(restoredChanged.exitCode, 0);
    assert.equal(freshChanged.exitCode, 0);
    assert.notEqual(restoredChanged.sourceSets.verifier.fingerprint, first.sourceSets.verifier.fingerprint);
    assert.equal(restoredChanged.sourceSets.verifier.fingerprint, freshChanged.sourceSets.verifier.fingerprint);
    assert.deepEqual(restoredChanged.evaluation.observations, freshChanged.evaluation.observations);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('malformed copied-root contract is process-invalid without eager import output or files', () => {
  const root = makeRepositoryCopy();
  try {
    const { logsDir, reportsDir } = makeAuditDirs(root);
    fs.writeFileSync(path.join(root, 'recipes/contracts/role-scorer-gates.v1.json'), '{ malformed json');
    for (const relativePath of ['scripts/gateproof/cli.mjs', 'scripts/gateproof/mutations.mjs']) {
      const moduleUrl = pathToFileURL(path.join(root, relativePath)).href;
      const imported = spawnSync(
        process.execPath,
        ['--input-type=module', '--eval', `await import(${JSON.stringify(moduleUrl)});`],
        { cwd: root, encoding: 'utf8' },
      );
      assert.equal(imported.status, 0, `${relativePath}: ${imported.stderr}`);
      assert.equal(imported.stdout, '', relativePath);
      assert.equal(imported.stderr, '', relativePath);
    }

    const executed = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--audit'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(executed.status, 2);
    assert.equal(executed.stdout, 'Stop condition: INVALID_INPUT\n');
    assert.equal(executed.stderr, '');
    assert.deepEqual(fs.readdirSync(logsDir), []);
    assert.deepEqual(fs.readdirSync(reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
