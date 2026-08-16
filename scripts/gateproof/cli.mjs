import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BOUNDED_CONCLUSION, verifyEvidencePair } from './audit.mjs';
import {
  canonicalJson,
  parseLinkedArtifactFrontmatter,
  validateContract,
} from './contract.mjs';

const MODULE_PATH = fs.realpathSync(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(path.dirname(MODULE_PATH), '../..');
const CONTRACT_PATH = 'recipes/contracts/role-scorer-gates.v1.json';
const PRODUCTION_SOURCE_PATHS = Object.freeze([
  'scripts/gateproof/cli.mjs',
  'scripts/score/role-scorer-core.mjs',
]);
const VERIFIER_SOURCE_PATHS = Object.freeze([
  'scripts/gateproof/audit.mjs',
  'scripts/gateproof/cases.mjs',
  'scripts/gateproof/cli.mjs',
  'scripts/gateproof/contract.mjs',
  'scripts/gateproof/fixtures/named-cases.json',
  'scripts/gateproof/invariants.mjs',
  'scripts/gateproof/mutations.mjs',
  'scripts/gateproof/worker.mjs',
]);
const PRODUCTION_UNSETTLED_FIELDS = Object.freeze([
  'weights.role_quality',
  'consider_floor',
  'gate_zero',
  'soft_timeline_threshold',
]);
const SNAPSHOT_CLASSIFICATION_REGISTRY = Object.freeze([
  Object.freeze({ snapshot_id: 'SNAPSHOT:consider-floor:below', snapshot_field: 'consider_floor', position: 'below' }),
  Object.freeze({ snapshot_id: 'SNAPSHOT:consider-floor:at', snapshot_field: 'consider_floor', position: 'at' }),
  Object.freeze({ snapshot_id: 'SNAPSHOT:consider-floor:above', snapshot_field: 'consider_floor', position: 'above' }),
  Object.freeze({ snapshot_id: 'SNAPSHOT:apply-threshold:below', snapshot_field: 'apply_threshold', position: 'below' }),
  Object.freeze({ snapshot_id: 'SNAPSHOT:apply-threshold:at', snapshot_field: 'apply_threshold', position: 'at' }),
  Object.freeze({ snapshot_id: 'SNAPSHOT:apply-threshold:above', snapshot_field: 'apply_threshold', position: 'above' }),
  Object.freeze({
    snapshot_id: 'SNAPSHOT:soft-timeline:above-apply-threshold',
    snapshot_field: 'soft_timeline_threshold',
    position: 'above-apply-threshold',
  }),
]);
const TRACE_TOLERANCE = 0.0001;
const WORKER_PROTOCOL_VERSION = 1;
const DEFAULT_EXECUTION_CONTEXT = 'default-production-worker';
const INJECTED_EXECUTION_CONTEXT = 'injected-test-harness';
const WORKER_MAX_BUFFER = 64 * 1024 * 1024;
const WORKER_STDOUT_MAX_CODE_POINTS = 16 * 1024;
const WORKER_STDOUT_MAX_LINES = 32;
const MAX_VISIBLE_PATH_CODE_POINTS = 4096;
const UNSAFE_STDOUT_CHARACTER_PATTERN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const FORBIDDEN_STDOUT_CLAIM_PATTERN = /\b(?:safe|safety|certified|universal(?:ly)?[\s_-]+correct|legal(?:ly)?[\s_-]+valid|fully[\s_-]+verified|adequately[\s_-]+tested|complete[\s_-]+assurance|based[\s_-]+on[\s_-]+true[\s_-]+upstream[\s_-]+evidence)\b/i;
const USAGE = 'Usage: node scripts/gateproof/cli.mjs --check\n       node scripts/gateproof/cli.mjs --audit';

export const EXIT_CODES = Object.freeze({
  NO_DECLARED_VIOLATION_OBSERVED: 0,
  INVALID_INPUT: 2,
  CONTRACT_VIOLATION: 3,
  MUTATION_SURVIVED: 4,
  CONTRACT_DRIFT: 5,
  HARNESS_ERROR: 6,
});

const STOP_CONDITION_BY_EXIT = new Map(
  Object.entries(EXIT_CODES).map(([stopCondition, exitCode]) => [exitCode, stopCondition]),
);
const WORKER_COMMON_KEYS = Object.freeze([
  'exitCode',
  'stopCondition',
  'mode',
  'timestamp',
  'executionContext',
  'contractFingerprint',
  'sourceSets',
  'stdout',
]);
const AUDIT_ENVELOPE_KEYS = Object.freeze([
  'schema_version',
  'run_id',
  'command_mode',
  'timestamp',
  'contract',
  'fingerprints',
  'source_sets',
  'case_definition',
  'adapter_id',
  'relations',
  'snapshot_classification',
  'validation',
  'violations',
  'violation_summary',
  'adapter_errors',
  'adapter_error_summary',
  'mutations',
  'counterexamples',
  'trace_reconciliation',
  'environment',
  'git',
  'options',
  'warnings',
  'stop_condition',
  'exit_code',
  'outcome',
  'untested_areas',
  'human_attestation',
  'conclusion',
]);

function productionAdapter(core) {
  const adapter = ({ roles, profile }) => ({ roles: core.scoreRoles(roles, profile) });
  adapter.adapter_id = 'production-role-scorer';
  return adapter;
}

function implementationDescriptor(core) {
  const { CONFIG, CONTRACT_VERSION } = core;
  return {
    contract_version: CONTRACT_VERSION,
    implementation_snapshot: {
      contract_version: CONTRACT_VERSION,
      weights: {
        sponsorship: CONFIG.weights.sponsorship,
        fit: CONFIG.weights.fit,
        role_quality: CONFIG.weights.role_quality,
      },
      apply_threshold: CONFIG.apply_threshold,
      consider_floor: CONFIG.consider_floor,
      gate_zero: CONFIG.gate_zero,
      soft_timeline_threshold: CONFIG.soft_timeline_threshold,
      unsettled: [...PRODUCTION_UNSETTLED_FIELDS],
    },
  };
}

function invalidInput(cause) {
  const error = new Error('GateProof input is invalid', { cause });
  error.code = 'INVALID_INPUT';
  return error;
}

function validateVisiblePath(value, label) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  if (UNSAFE_STDOUT_CHARACTER_PATTERN.test(value)) {
    throw new TypeError(`${label} contains an unsafe control or format character`);
  }
  if ([...value].length > MAX_VISIBLE_PATH_CODE_POINTS) {
    throw new TypeError(`${label} is too long`);
  }
  if (!value.trim()) throw new TypeError(`${label} must be nonblank`);
  return value;
}

function fileSha256(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function canonicalSourceJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalSourceJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalSourceJson(value[key])}`
  )).join(',')}}`;
}

function sourceSetSnapshot(root, paths) {
  const files = paths.map((relativePath) => ({
    path: relativePath,
    sha256: fileSha256(path.resolve(root, relativePath)),
  })).sort((left, right) => Buffer.compare(Buffer.from(left.path, 'utf8'), Buffer.from(right.path, 'utf8')));
  return {
    files,
    fingerprint: createHash('sha256').update(canonicalSourceJson(files)).digest('hex'),
  };
}

function captureSourceSets(root) {
  return {
    production: sourceSetSnapshot(root, PRODUCTION_SOURCE_PATHS),
    verifier: sourceSetSnapshot(root, VERIFIER_SOURCE_PATHS),
  };
}

function sourceChanged(cause) {
  const error = new Error('GateProof source changed during the run', { cause });
  error.code = 'SOURCE_SNAPSHOT_CHANGED';
  return error;
}

function assertSourceSetsUnchanged(root, expected) {
  let observed;
  try {
    observed = captureSourceSets(root);
  } catch (error) {
    throw sourceChanged(error);
  }
  if (canonicalSourceJson(observed) !== canonicalSourceJson(expected)) {
    throw sourceChanged();
  }
}

function sourceHash(sourceSets, relativePath) {
  const member = [...sourceSets.production.files, ...sourceSets.verifier.files]
    .find((file) => file.path === relativePath);
  if (!member) throw new Error(`source path was not captured: ${relativePath}`);
  return member.sha256;
}

function invokeWithSourceCheck(root, sourceSets, operation) {
  let result;
  let operationError;
  try {
    result = operation();
  } catch (error) {
    operationError = error;
  }
  assertSourceSetsUnchanged(root, sourceSets);
  if (operationError) throw operationError;
  return result;
}

async function importRootModule(root, relativePath, sourceSets) {
  const absolute = path.resolve(root, relativePath);
  const moduleUrl = pathToFileURL(absolute);
  moduleUrl.searchParams.set('gateproof_sha256', sourceHash(sourceSets, relativePath));
  return import(moduleUrl.href);
}

function assertRootCliMatches(root) {
  const suppliedCli = path.resolve(root, 'scripts/gateproof/cli.mjs');
  if (fs.realpathSync(suppliedCli) === MODULE_PATH) return;
  if (!fs.readFileSync(suppliedCli).equals(fs.readFileSync(MODULE_PATH))) {
    const error = new Error('supplied root CLI does not match the executing GateProof API module');
    error.code = 'ROOT_SOURCE_MISMATCH';
    throw error;
  }
}

async function loadContractRuntime(root, sourceSets) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(root, CONTRACT_PATH), 'utf8'));
  } catch (error) {
    throw invalidInput(error);
  }
  const contractApi = await importRootModule(root, 'scripts/gateproof/contract.mjs', sourceSets);
  assertSourceSetsUnchanged(root, sourceSets);
  let contract;
  try {
    contract = contractApi.validateContract(parsed);
  } catch (error) {
    throw invalidInput(error);
  }
  return { contract, contractApi, sourceSets };
}

async function loadRootRuntime(root, contractRuntime) {
  const { sourceSets } = contractRuntime;
  const [audit, cases, invariants, mutations, core] = await Promise.all([
    importRootModule(root, 'scripts/gateproof/audit.mjs', sourceSets),
    importRootModule(root, 'scripts/gateproof/cases.mjs', sourceSets),
    importRootModule(root, 'scripts/gateproof/invariants.mjs', sourceSets),
    importRootModule(root, 'scripts/gateproof/mutations.mjs', sourceSets),
    importRootModule(root, 'scripts/score/role-scorer-core.mjs', sourceSets),
  ]);
  assertSourceSetsUnchanged(root, sourceSets);
  return { ...contractRuntime, audit, cases, invariants, mutations, core };
}

function artifactVersion(root, artifactPath, parser) {
  const absolute = path.resolve(root, artifactPath);
  try {
    return parser(fs.readFileSync(absolute, 'utf8'), artifactPath).contract_version;
  } catch {
    return null;
  }
}

function linkedVersions(
  root,
  contract,
  fixtureDomain,
  parser = parseLinkedArtifactFrontmatter,
) {
  return {
    recipe: artifactVersion(root, contract.linked_artifacts.recipe, parser),
    card: artifactVersion(root, contract.linked_artifacts.card, parser),
    fixture_domain: fixtureDomain,
  };
}

function timestampFrom(now) {
  const supplied = typeof now === 'function' ? now() : now;
  const date = supplied === undefined ? new Date() : supplied instanceof Date ? supplied : new Date(supplied);
  if (!Number.isFinite(date.getTime())) throw new TypeError('now must identify a valid timestamp');
  return date.toISOString();
}

function gitMetadata(root) {
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
  if (commit.status !== 0 || status.status !== 0) {
    return { available: false, reason: 'Git metadata unavailable for this repository root.' };
  }
  const changedPaths = status.stdout.split('\n').filter(Boolean).map((line) => line.slice(3));
  return {
    available: true,
    commit: commit.stdout.trim(),
    tracked_worktree_state: changedPaths.length ? 'dirty' : 'clean',
    changed_paths: changedPaths,
  };
}

function relationLines(contract, evaluation) {
  return contract.rules.map((rule) => {
    const observations = evaluation.observations.filter((item) => item.rule_id === rule.id);
    const violations = observations.filter((item) => item.status === 'violated').length;
    return `${rule.id}: ${observations.length} observations (${violations} violated)`;
  });
}

function snapshotClassificationLine(evaluation) {
  const snapshot = evaluation.snapshot_classification;
  return `Snapshot classification: ${snapshot.observations.length} observations (${snapshot.violated.numerator} violated)`;
}

function summary({
  contract,
  productionFingerprint,
  executionContext,
  evaluation,
  exitCode,
  boundedConclusion,
  mutationResults,
  evidencePaths,
}) {
  const lines = [
    `Contract version: ${contract.contract_version}`,
    `Production fingerprint: ${productionFingerprint.slice(0, 12)}`,
    `Execution context: ${executionContext}`,
    ...relationLines(contract, evaluation),
    snapshotClassificationLine(evaluation),
  ];
  if (mutationResults) {
    lines.push(...mutationResults.map((result) => `${result.mutation_id}: ${result.state}`));
  }
  if (evidencePaths) {
    validateVisiblePath(evidencePaths.jsonPath, 'JSON evidence path');
    validateVisiblePath(evidencePaths.markdownPath, 'Markdown evidence path');
    lines.push(`JSON evidence: ${evidencePaths.jsonPath}`);
    lines.push(`Markdown assurance case: ${evidencePaths.markdownPath}`);
  }
  if (exitCode === EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED) lines.push(boundedConclusion);
  else lines.push(`Stop condition: ${Object.keys(EXIT_CODES).find((key) => EXIT_CODES[key] === exitCode)}`);
  return `${lines.join('\n')}\n`;
}

function stopped(exitCode, extras = {}) {
  const stopCondition = Object.keys(EXIT_CODES).find((key) => EXIT_CODES[key] === exitCode);
  return {
    exitCode,
    stopCondition,
    stdout: `Stop condition: ${stopCondition}\n`,
    ...extras,
  };
}

function isValidMode(mode) {
  return mode === 'check' || mode === 'audit';
}

function auditExitFromEvidence(envelope) {
  const reasons = new Set(envelope.outcome.failure_reasons);
  if (reasons.has('PRODUCTION_VIOLATIONS')
    || reasons.has('ADAPTER_ERRORS')
    || reasons.has('SNAPSHOT_CLASSIFICATION_VIOLATIONS')) {
    return EXIT_CODES.CONTRACT_VIOLATION;
  }
  if (reasons.has('MUTATION_SURVIVORS') || reasons.has('INCOMPLETE_MUTATION_COVERAGE')) {
    return EXIT_CODES.MUTATION_SURVIVED;
  }
  return envelope.outcome.status === 'clean'
    ? EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED
    : EXIT_CODES.HARNESS_ERROR;
}

async function runGateProofInProcess(options = {}, internal = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }
  const {
    mode,
    now = undefined,
    adapter = undefined,
    mutationSet = undefined,
  } = options;
  const root = options.root === undefined ? DEFAULT_ROOT : options.root;
  if (!isValidMode(mode)) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }
  let logsDir;
  let reportsDir;
  try {
    validateVisiblePath(root, 'root');
    logsDir = options.logsDir === undefined ? path.join(root, 'logs') : options.logsDir;
    reportsDir = options.reportsDir === undefined
      ? path.join(root, 'reports/generated')
      : options.reportsDir;
    validateVisiblePath(logsDir, 'logsDir');
    validateVisiblePath(reportsDir, 'reportsDir');
  } catch (error) {
    return stopped(EXIT_CODES.INVALID_INPUT, { error });
  }

  let contractRuntime;
  try {
    assertRootCliMatches(root);
    const sourceSets = captureSourceSets(root);
    if (internal.expectedSourceSets
      && canonicalSourceJson(sourceSets) !== canonicalSourceJson(internal.expectedSourceSets)) {
      throw sourceChanged();
    }
    contractRuntime = await loadContractRuntime(root, sourceSets);
  } catch (error) {
    return stopped(error?.code === 'INVALID_INPUT'
      ? EXIT_CODES.INVALID_INPUT
      : EXIT_CODES.HARNESS_ERROR, { error });
  }

  let runtime;
  try {
    runtime = await loadRootRuntime(root, contractRuntime);
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { error });
  }

  const { contract, contractApi, sourceSets } = runtime;
  const executionContext = internal.executionContext ?? INJECTED_EXECUTION_CONTEXT;
  let timestamp;
  let cases;
  try {
    timestamp = invokeWithSourceCheck(root, sourceSets, () => timestampFrom(now));
    cases = invokeWithSourceCheck(root, sourceSets, () => runtime.cases.generateCases(contract));
  } catch (error) {
    return stopped(error?.code === 'SOURCE_SNAPSHOT_CHANGED'
      ? EXIT_CODES.HARNESS_ERROR
      : EXIT_CODES.INVALID_INPUT, { error });
  }

  let links;
  let drift;
  try {
    links = linkedVersions(
      root,
      contract,
      cases.definition.fixture_domain,
      contractApi.parseLinkedArtifactFrontmatter,
    );
    drift = invokeWithSourceCheck(root, sourceSets, () => (
      contractApi.checkDrift(contract, implementationDescriptor(runtime.core), links)
    ));
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { error });
  }
  if (!drift.ok) return stopped(EXIT_CODES.CONTRACT_DRIFT, { contract, drift });

  let evaluation;
  try {
    const activeAdapter = adapter ?? productionAdapter(runtime.core);
    evaluation = invokeWithSourceCheck(root, sourceSets, () => (
      runtime.invariants.evaluateAdapter({ contract, cases, adapter: activeAdapter })
    ));
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { contract, drift, error });
  }

  const productionFailed = evaluation.violations.length > 0
    || evaluation.adapter_errors.length > 0
    || evaluation.snapshot_classification.violated.numerator > 0;
  if (mode === 'check') {
    try {
      assertSourceSetsUnchanged(root, sourceSets);
    } catch (error) {
      return stopped(EXIT_CODES.HARNESS_ERROR, { contract, drift, evaluation, sourceSets, error });
    }
    const exitCode = productionFailed ? EXIT_CODES.CONTRACT_VIOLATION : EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED;
    return {
      exitCode,
      stopCondition: exitCode === 0 ? 'NO_DECLARED_VIOLATION_OBSERVED' : 'CONTRACT_VIOLATION',
      contract,
      drift,
      evaluation,
      sourceSets,
      stdout: summary({
        contract,
        productionFingerprint: sourceSets.production.fingerprint,
        executionContext,
        evaluation,
        exitCode,
        boundedConclusion: runtime.audit.BOUNDED_CONCLUSION,
      }),
    };
  }

  let mutationResults;
  try {
    const activeMutationSet = mutationSet ?? runtime.mutations.createMutations(contract);
    mutationResults = invokeWithSourceCheck(root, sourceSets, () => (
      runtime.mutations.runMutationChallenge({
        contract,
        cases,
        mutations: activeMutationSet,
      })
    ));
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { contract, drift, evaluation, sourceSets, error });
  }

  let envelope;
  let evidencePaths;
  try {
    const context = {
      timestamp,
      mode: 'audit',
      contract,
      source_sets: {
        production: sourceSets.production.files,
        verifier: sourceSets.verifier.files,
      },
      cases,
      evaluation,
      mutation_results: mutationResults,
      environment: {
        node_version: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      git: gitMetadata(root),
      options: { mode: 'audit', mutation_challenge: true, execution_context: executionContext },
      warnings: [
        ...(executionContext === INJECTED_EXECUTION_CONTEXT
          ? ['Execution context: injected-test-harness; this evidence is not a default production run.']
          : []),
      ],
      untested_areas: [],
      trace_tolerance: TRACE_TOLERANCE,
    };
    envelope = invokeWithSourceCheck(root, sourceSets, () => runtime.audit.buildEvidence({
      ...context,
      stop_condition: 'NO_DECLARED_VIOLATION_OBSERVED',
      exit_code: EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED,
    }));
    const derivedExitCode = auditExitFromEvidence(envelope);
    const derivedStopCondition = Object.keys(EXIT_CODES)
      .find((key) => EXIT_CODES[key] === derivedExitCode);
    if (derivedExitCode !== EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED) {
      envelope = invokeWithSourceCheck(root, sourceSets, () => runtime.audit.buildEvidence({
        ...context,
        stop_condition: derivedStopCondition,
        exit_code: derivedExitCode,
      }));
    }
    assertSourceSetsUnchanged(root, sourceSets);
    evidencePaths = runtime.audit.writeEvidencePair(envelope, { logsDir, reportsDir });
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, {
      contract,
      drift,
      evaluation,
      sourceSets,
      mutationResults,
      error,
    });
  }

  const exitCode = envelope.exit_code;
  const stopCondition = envelope.stop_condition;

  return {
    exitCode,
    stopCondition,
    contract,
    drift,
    evaluation,
    sourceSets,
    mutationResults,
    envelope,
    evidencePaths,
    stdout: summary({
      contract,
      productionFingerprint: sourceSets.production.fingerprint,
      executionContext,
      evaluation,
      exitCode,
      boundedConclusion: runtime.audit.BOUNDED_CONCLUSION,
      mutationResults,
      evidencePaths,
    }),
  };
}

function contextualize(result, executionContext) {
  return { ...result, executionContext };
}

function isPlainRecord(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  if (!isPlainRecord(value)) return false;
  const observed = Object.keys(value).sort();
  const expected = [...keys].sort();
  return observed.length === expected.length
    && observed.every((key, index) => key === expected[index]);
}

function hasAllowedKeys(value, allowed, required) {
  return isPlainRecord(value)
    && Object.keys(value).every((key) => allowed.includes(key))
    && required.every((key) => Object.hasOwn(value, key));
}

function expectedWorkerKeys(mode, exitCode) {
  if (exitCode === EXIT_CODES.CONTRACT_DRIFT) {
    return [...WORKER_COMMON_KEYS, 'contract', 'drift'];
  }
  if (mode === 'check'
    && [EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED, EXIT_CODES.CONTRACT_VIOLATION].includes(exitCode)) {
    return [...WORKER_COMMON_KEYS, 'contract', 'drift', 'evaluation'];
  }
  if (mode === 'audit'
    && [
      EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED,
      EXIT_CODES.CONTRACT_VIOLATION,
      EXIT_CODES.MUTATION_SURVIVED,
    ].includes(exitCode)) {
    return [
      ...WORKER_COMMON_KEYS,
      'contract',
      'drift',
      'evaluation',
      'mutationResults',
      'envelope',
      'evidencePaths',
    ];
  }
  return WORKER_COMMON_KEYS;
}

function workerFailureResult(request) {
  return {
    exitCode: EXIT_CODES.HARNESS_ERROR,
    stopCondition: 'HARNESS_ERROR',
    mode: request.mode,
    timestamp: request.timestamp,
    executionContext: DEFAULT_EXECUTION_CONTEXT,
    contractFingerprint: request.expectedContractFingerprint,
    sourceSets: request.expectedSourceSets,
    stdout: 'Stop condition: HARNESS_ERROR\n',
  };
}

function normalizeWorkerResult(result, request) {
  const stopCondition = STOP_CONDITION_BY_EXIT.get(result?.exitCode);
  const modeExitAllowed = request.mode === 'audit'
    || result?.exitCode !== EXIT_CODES.MUTATION_SURVIVED;
  if (!stopCondition || result?.stopCondition !== stopCondition || !modeExitAllowed) {
    return workerFailureResult(request);
  }
  const normalized = {
    exitCode: result.exitCode,
    stopCondition,
    mode: request.mode,
    timestamp: request.timestamp,
    executionContext: DEFAULT_EXECUTION_CONTEXT,
    contractFingerprint: request.expectedContractFingerprint,
    sourceSets: result.sourceSets ?? request.expectedSourceSets,
    stdout: typeof result.stdout === 'string'
      ? result.stdout
      : `Stop condition: ${stopCondition}\n`,
  };
  const requiredKeys = expectedWorkerKeys(request.mode, result.exitCode)
    .filter((key) => !WORKER_COMMON_KEYS.includes(key));
  if (requiredKeys.some((key) => !Object.hasOwn(result, key))) {
    return workerFailureResult(request);
  }
  for (const key of requiredKeys) normalized[key] = result[key];
  return normalized;
}

function captureDirectoryState(directory) {
  if (!fs.existsSync(directory)) return { exists: false, type: null, entries: [] };
  const rootStat = fs.lstatSync(directory);
  if (!rootStat.isDirectory()) return { exists: true, type: 'other', entries: [] };
  const entries = [];
  const visit = (current, prefix = '') => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(current, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isDirectory()) {
        entries.push({ path: relative, type: 'directory' });
        visit(absolute, relative);
      } else if (stat.isFile()) {
        entries.push({ path: relative, type: 'file', sha256: fileSha256(absolute) });
      } else if (stat.isSymbolicLink()) {
        entries.push({ path: relative, type: 'symlink', target: fs.readlinkSync(absolute) });
      } else {
        entries.push({ path: relative, type: 'other' });
      }
    }
  };
  visit(directory);
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return { exists: true, type: 'directory', entries };
}

function repositoryMetadata(stat) {
  return {
    mode: Number(stat.mode & 0o7777n),
    size: stat.size.toString(),
    mtime_ns: stat.mtimeNs.toString(),
    ctime_ns: stat.ctimeNs.toString(),
    uid: stat.uid.toString(),
    gid: stat.gid.toString(),
    nlink: stat.nlink.toString(),
  };
}

function captureRepositoryTree(root) {
  const entries = [{
    path: '.',
    type: 'directory',
    ...repositoryMetadata(fs.lstatSync(root, { bigint: true })),
  }];
  const visit = (directory, prefix = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relative === '.git' || relative.startsWith('.git/')) continue;
      const absolute = path.join(directory, entry.name);
      const stat = fs.lstatSync(absolute, { bigint: true });
      const common = { path: relative, ...repositoryMetadata(stat) };
      if (stat.isDirectory()) {
        entries.push({ ...common, type: 'directory' });
        visit(absolute, relative);
      } else if (stat.isFile()) {
        entries.push({ ...common, type: 'file', sha256: fileSha256(absolute) });
      } else if (stat.isSymbolicLink()) {
        entries.push({ ...common, type: 'symlink', target: fs.readlinkSync(absolute) });
      } else {
        entries.push({ ...common, type: 'other' });
      }
    }
  };
  visit(root);
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.path, 'utf8'), Buffer.from(right.path, 'utf8')));
  return entries;
}

function assertRepositoryTreeUnchanged(root, before) {
  const after = captureRepositoryTree(root);
  if (canonicalJson(before) === canonicalJson(after)) return;
  const beforeByPath = new Map(before.map((entry) => [entry.path, entry]));
  const afterByPath = new Map(after.map((entry) => [entry.path, entry]));
  const changedPaths = [...new Set([...beforeByPath.keys(), ...afterByPath.keys()])]
    .filter((entryPath) => canonicalJson(beforeByPath.get(entryPath)) !== canonicalJson(afterByPath.get(entryPath)))
    .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
  const error = new Error(`GateProof worker changed ${changedPaths.length} repository path(s)`);
  error.code = 'REPOSITORY_TREE_CHANGED';
  error.changed_path_count = changedPaths.length;
  error.changed_paths = changedPaths;
  throw error;
}

function captureOutputState(logsDir, reportsDir) {
  const directories = new Map();
  for (const directory of [logsDir, reportsDir]) {
    const absolute = path.resolve(directory);
    if (!directories.has(absolute)) directories.set(absolute, captureDirectoryState(absolute));
  }
  return directories;
}

function outputStateMatches(left, right) {
  if (left.size !== right.size) return false;
  return [...left].every(([directory, state]) => (
    right.has(directory) && canonicalJson(state) === canonicalJson(right.get(directory))
  ));
}

function stagedOutputIsEmpty(logsDir, reportsDir) {
  return [logsDir, reportsDir].every((directory) => {
    const state = captureDirectoryState(directory);
    return state.exists && state.type === 'directory' && state.entries.length === 0;
  });
}

function pathIsImmediateChild(filePath, directory, extension) {
  validateVisiblePath(filePath, 'evidence path');
  validateVisiblePath(directory, 'evidence directory');
  const absolutePath = path.resolve(filePath);
  const absoluteDirectory = path.resolve(directory);
  return path.dirname(absolutePath) === absoluteDirectory
    && path.extname(absolutePath) === extension
    && path.basename(absolutePath).startsWith('gateproof-');
}

function validateDriftRecord(drift, expectedOk) {
  if (!hasExactKeys(drift, ['ok', 'mismatches'])
    || drift.ok !== expectedOk
    || !Array.isArray(drift.mismatches)
    || (expectedOk ? drift.mismatches.length !== 0 : drift.mismatches.length === 0)) {
    throw new TypeError('worker drift record is contradictory');
  }
  for (const mismatch of drift.mismatches) {
    if (!hasExactKeys(mismatch, ['path', 'expected', 'observed'])
      || typeof mismatch.path !== 'string'
      || !mismatch.path.trim()) {
      throw new TypeError('worker drift mismatch is malformed');
    }
  }
}

function validateSnapshotClassificationRecord(snapshot, contract) {
  if (!hasExactKeys(snapshot, ['observations', 'held', 'violated'])
    || !Array.isArray(snapshot.observations)
    || snapshot.observations.length === 0
    || !isPlainRecord(snapshot.held)
    || !isPlainRecord(snapshot.violated)) {
    throw new TypeError('worker snapshot classification is malformed');
  }
  const members = new Set();
  const observedRegistry = [];
  const heldMembers = [];
  const violatedMembers = [];
  const recommendations = new Set(Object.keys(contract.recommendation_order));
  for (const observation of snapshot.observations) {
    if (!hasExactKeys(observation, [
      'snapshot_id',
      'snapshot_field',
      'position',
      'expected_composite',
      'observed_composite',
      'expected_machine_recommendation',
      'observed_machine_recommendation',
      'status',
    ]) || typeof observation.snapshot_id !== 'string'
      || typeof observation.snapshot_field !== 'string'
      || typeof observation.position !== 'string'
      || typeof observation.expected_composite !== 'number'
      || !Number.isFinite(observation.expected_composite)
      || (observation.observed_composite !== null
        && (typeof observation.observed_composite !== 'number' || !Number.isFinite(observation.observed_composite)))
      || !recommendations.has(observation.expected_machine_recommendation)
      || (observation.observed_machine_recommendation !== null
        && !recommendations.has(observation.observed_machine_recommendation))
      || !['held', 'violated'].includes(observation.status)
      || members.has(observation.snapshot_id)) {
      throw new TypeError('worker snapshot observation is malformed');
    }
    members.add(observation.snapshot_id);
    observedRegistry.push({
      snapshot_id: observation.snapshot_id,
      snapshot_field: observation.snapshot_field,
      position: observation.position,
    });
    (observation.status === 'held' ? heldMembers : violatedMembers).push(observation.snapshot_id);
  }
  if (canonicalJson(observedRegistry) !== canonicalJson(SNAPSHOT_CLASSIFICATION_REGISTRY)) {
    throw new TypeError('worker snapshot classification registry drifted');
  }
  const expectedHeld = {
    numerator: heldMembers.length,
    denominator: snapshot.observations.length,
    members: heldMembers,
  };
  const expectedViolated = {
    numerator: violatedMembers.length,
    denominator: snapshot.observations.length,
    members: violatedMembers,
  };
  if (!hasExactKeys(snapshot.held, ['numerator', 'denominator', 'members'])
    || !hasExactKeys(snapshot.violated, ['numerator', 'denominator', 'members'])
    || canonicalJson(snapshot.held) !== canonicalJson(expectedHeld)
    || canonicalJson(snapshot.violated) !== canonicalJson(expectedViolated)) {
    throw new TypeError('worker snapshot summaries contradict observations');
  }
  return violatedMembers.length > 0;
}

function validateEvaluationRecord(evaluation, contract) {
  if (!hasExactKeys(evaluation, [
    'adapter_id',
    'observations',
    'violations',
    'validation_observations',
    'adapter_errors',
    'snapshot_classification',
  ]) || typeof evaluation.adapter_id !== 'string' || !evaluation.adapter_id.trim()) {
    throw new TypeError('worker evaluation is malformed');
  }
  for (const key of ['observations', 'violations', 'validation_observations', 'adapter_errors']) {
    if (!Array.isArray(evaluation[key]) || evaluation[key].some((item) => !isPlainRecord(item))) {
      throw new TypeError(`worker evaluation ${key} is malformed`);
    }
  }
  const declaredRules = new Set(contract.rules.map((rule) => rule.id));
  const observationMembers = new Set();
  const violatedMembers = new Set();
  for (const observation of evaluation.observations) {
    if (!hasAllowedKeys(
      observation,
      ['rule_id', 'case_id', 'status', 'detail'],
      ['rule_id', 'case_id', 'status'],
    ) || !declaredRules.has(observation.rule_id)
      || typeof observation.case_id !== 'string'
      || !['held', 'violated'].includes(observation.status)
      || (Object.hasOwn(observation, 'detail') && typeof observation.detail !== 'string')) {
      throw new TypeError('worker evaluation observation is malformed');
    }
    const member = `${observation.rule_id}:${observation.case_id}`;
    if (observationMembers.has(member)) throw new TypeError('worker evaluation observations are duplicated');
    observationMembers.add(member);
    if (observation.status === 'violated') violatedMembers.add(member);
  }
  if ([...declaredRules].some((ruleId) => (
    !evaluation.observations.some((observation) => observation.rule_id === ruleId)
  ))) {
    throw new TypeError('worker evaluation is missing a declared relation');
  }
  const recordedViolationMembers = new Set(evaluation.violations.map((violation) => {
    if (!hasAllowedKeys(
      violation,
      [
        'rule_id',
        'case_id',
        'detail',
        'observed',
        'changed_field_count',
        'fixture_class',
        'value_class',
        'role_id',
        'declared_domain',
      ],
      [
        'rule_id',
        'case_id',
        'detail',
        'changed_field_count',
        'fixture_class',
        'value_class',
        'role_id',
        'declared_domain',
      ],
    ) || !declaredRules.has(violation.rule_id)
      || typeof violation.case_id !== 'string'
      || typeof violation.detail !== 'string'
      || !Number.isInteger(violation.changed_field_count)
      || violation.changed_field_count < 0
      || typeof violation.fixture_class !== 'string'
      || typeof violation.value_class !== 'string'
      || typeof violation.role_id !== 'string'
      || typeof violation.declared_domain !== 'string') {
      throw new TypeError('worker evaluation violation is malformed');
    }
    return `${violation.rule_id}:${violation.case_id}`;
  }));
  if (recordedViolationMembers.size !== evaluation.violations.length) {
    throw new TypeError('worker evaluation violations are duplicated');
  }
  if (canonicalJson([...violatedMembers].sort()) !== canonicalJson([...recordedViolationMembers].sort())) {
    throw new TypeError('worker evaluation violation fields are contradictory');
  }
  const validationMembers = new Set();
  for (const observation of evaluation.validation_observations) {
    if (!hasAllowedKeys(
      observation,
      ['rule_id', 'case_id', 'validation_class', 'required_gate', 'error_code'],
      ['rule_id', 'case_id', 'validation_class', 'error_code'],
    ) || typeof observation.rule_id !== 'string'
      || typeof observation.case_id !== 'string'
      || typeof observation.validation_class !== 'string'
      || typeof observation.error_code !== 'string'
      || (Object.hasOwn(observation, 'required_gate') && typeof observation.required_gate !== 'string')) {
      throw new TypeError('worker validation observation is malformed');
    }
    const member = `${observation.rule_id}:${observation.case_id}:${observation.validation_class}`;
    if (validationMembers.has(member)) throw new TypeError('worker validation observations are duplicated');
    validationMembers.add(member);
  }
  const adapterErrorMembers = new Set();
  for (const error of evaluation.adapter_errors) {
    if (!hasExactKeys(error, ['rule_id', 'case_id', 'error_code'])
      || typeof error.rule_id !== 'string'
      || typeof error.case_id !== 'string'
      || typeof error.error_code !== 'string') {
      throw new TypeError('worker adapter error is malformed');
    }
    const member = `${error.rule_id}:${error.case_id}`;
    if (adapterErrorMembers.has(member)) throw new TypeError('worker adapter errors are duplicated');
    adapterErrorMembers.add(member);
  }
  const snapshotFailed = validateSnapshotClassificationRecord(evaluation.snapshot_classification, contract);
  return evaluation.violations.length > 0 || evaluation.adapter_errors.length > 0 || snapshotFailed;
}

function validateMutationResultAgreement(mutationResults, envelope) {
  const storedResults = envelope.mutations?.results;
  if (!Array.isArray(mutationResults)
    || !Array.isArray(storedResults)
    || mutationResults.length !== storedResults.length) {
    throw new TypeError('worker mutation results are incomplete');
  }
  const storedById = new Map();
  for (const stored of storedResults) {
    if (!isPlainRecord(stored)
      || typeof stored.mutation_id !== 'string'
      || storedById.has(stored.mutation_id)) {
      throw new TypeError('stored mutation results are malformed');
    }
    storedById.set(stored.mutation_id, stored);
  }
  const observedIds = new Set();
  for (const observed of mutationResults) {
    if (!hasExactKeys(observed, [
      'mutation_id',
      'state',
      'targeted_rules',
      'violations',
      'counterexample',
    ]) || typeof observed.mutation_id !== 'string'
      || observedIds.has(observed.mutation_id)
      || !storedById.has(observed.mutation_id)
      || canonicalJson(observed) !== canonicalJson(storedById.get(observed.mutation_id))) {
      throw new TypeError('worker mutation result contradicts stored evidence');
    }
    observedIds.add(observed.mutation_id);
  }
}

function validateEvaluationAgreement(evaluation, envelope) {
  const storedObservations = envelope.relations?.flatMap((relation) => relation.observations);
  if (evaluation.adapter_id !== envelope.adapter_id
    || !Array.isArray(storedObservations)
    || canonicalJson(evaluation.observations) !== canonicalJson(storedObservations)
    || canonicalJson(evaluation.violations) !== canonicalJson(envelope.violations)
    || canonicalJson(evaluation.validation_observations)
      !== canonicalJson(envelope.validation?.observations)
    || canonicalJson(evaluation.adapter_errors) !== canonicalJson(envelope.adapter_errors)
    || canonicalJson(evaluation.snapshot_classification.observations)
      !== canonicalJson(envelope.snapshot_classification?.observations)
    || canonicalJson(evaluation.snapshot_classification.held)
      !== canonicalJson(envelope.snapshot_classification?.held)
    || canonicalJson(evaluation.snapshot_classification.violated)
      !== canonicalJson(envelope.snapshot_classification?.violated)) {
    throw new TypeError('worker evaluation contradicts stored evidence');
  }
}

function contractAtRoot(root) {
  const parsed = JSON.parse(fs.readFileSync(path.join(root, CONTRACT_PATH), 'utf8'));
  return validateContract(parsed);
}

function validateWorkerStdout(stdout, expected, exitCode) {
  if (typeof stdout !== 'string'
    || !stdout.endsWith('\n')
    || [...stdout].length > WORKER_STDOUT_MAX_CODE_POINTS
    || stdout.split('\n').length - 1 > WORKER_STDOUT_MAX_LINES
    || UNSAFE_STDOUT_CHARACTER_PATTERN.test(stdout.replaceAll('\n', ''))
    || FORBIDDEN_STDOUT_CLAIM_PATTERN.test(stdout)
    || stdout !== expected) {
    throw new TypeError('worker stdout is unsafe or contradictory');
  }
  const conclusionCount = stdout.split(BOUNDED_CONCLUSION).length - 1;
  if (conclusionCount !== (exitCode === EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED ? 1 : 0)) {
    throw new TypeError('worker stdout conclusion is contradictory');
  }
}

function expectedStdout(result, request) {
  if (![0, 3, 4].includes(result.exitCode)) {
    return `Stop condition: ${result.stopCondition}\n`;
  }
  return summary({
    contract: result.contract,
    productionFingerprint: result.sourceSets.production.fingerprint,
    executionContext: DEFAULT_EXECUTION_CONTEXT,
    evaluation: result.evaluation,
    exitCode: result.exitCode,
    boundedConclusion: BOUNDED_CONCLUSION,
    mutationResults: request.mode === 'audit' ? result.mutationResults : undefined,
    evidencePaths: request.mode === 'audit' ? result.evidencePaths : undefined,
  });
}

function validateWorkerResult(value, request) {
  if (!isPlainRecord(value)
    || !STOP_CONDITION_BY_EXIT.has(value.exitCode)
    || value.stopCondition !== STOP_CONDITION_BY_EXIT.get(value.exitCode)
    || value.mode !== request.mode
    || value.timestamp !== request.timestamp
    || value.executionContext !== DEFAULT_EXECUTION_CONTEXT
    || value.contractFingerprint !== request.expectedContractFingerprint
    || canonicalJson(value.sourceSets) !== canonicalJson(request.expectedSourceSets)
    || !hasExactKeys(value, expectedWorkerKeys(request.mode, value.exitCode))) {
    throw new TypeError('worker result schema or identity mismatch');
  }
  if (request.mode === 'check' && value.exitCode === EXIT_CODES.MUTATION_SURVIVED) {
    throw new TypeError('check mode cannot report mutation survival');
  }
  if ([0, 3, 4, 5].includes(value.exitCode)) {
    const expectedContract = contractAtRoot(request.root);
    if (canonicalJson(value.contract) !== canonicalJson(expectedContract)) {
      throw new TypeError('worker contract identity mismatch');
    }
    validateDriftRecord(value.drift, value.exitCode !== EXIT_CODES.CONTRACT_DRIFT);
  }
  if ((request.mode === 'check' && [0, 3].includes(value.exitCode))
    || (request.mode === 'audit' && [0, 3, 4].includes(value.exitCode))) {
    const productionFailed = validateEvaluationRecord(value.evaluation, value.contract);
    if ((value.exitCode === EXIT_CODES.CONTRACT_VIOLATION) !== productionFailed
      && !(request.mode === 'audit' && value.exitCode === EXIT_CODES.CONTRACT_VIOLATION)) {
      throw new TypeError('worker exit precedence contradicts production evidence');
    }
    if (request.mode === 'audit') {
      if (!Array.isArray(value.mutationResults)
        || !isPlainRecord(value.envelope)
        || !hasExactKeys(value.envelope, AUDIT_ENVELOPE_KEYS)
        || value.envelope.schema_version !== 'gateproof-evidence.v1'
        || !hasExactKeys(value.evidencePaths, ['jsonPath', 'markdownPath'])
        || !pathIsImmediateChild(value.evidencePaths.jsonPath, request.logsDir, '.json')
        || !pathIsImmediateChild(value.evidencePaths.markdownPath, request.reportsDir, '.md')
        || path.resolve(value.evidencePaths.jsonPath) === path.resolve(value.evidencePaths.markdownPath)
        || value.envelope.command_mode !== 'audit'
        || value.envelope.timestamp !== request.timestamp
        || value.envelope.exit_code !== value.exitCode
        || value.envelope.stop_condition !== value.stopCondition
        || !hasExactKeys(value.envelope.options, ['mode', 'mutation_challenge', 'execution_context'])
        || value.envelope.options.mode !== 'audit'
        || value.envelope.options.mutation_challenge !== true
        || value.envelope.options.execution_context !== DEFAULT_EXECUTION_CONTEXT
        || canonicalJson(value.envelope.contract) !== canonicalJson(value.contract)
        || canonicalJson(value.envelope.source_sets?.production?.manifest)
          !== canonicalJson(request.expectedSourceSets.production.files)
        || canonicalJson(value.envelope.source_sets?.verifier?.manifest)
          !== canonicalJson(request.expectedSourceSets.verifier.files)
        || auditExitFromEvidence(value.envelope) !== value.exitCode) {
        throw new TypeError('worker audit result is contradictory');
      }
      const expectedJsonPath = path.join(request.logsDir, `gateproof-${value.envelope.run_id}.json`);
      const expectedMarkdownPath = path.join(request.reportsDir, `gateproof-${value.envelope.run_id}.md`);
      if (path.resolve(value.evidencePaths.jsonPath) !== path.resolve(expectedJsonPath)
        || path.resolve(value.evidencePaths.markdownPath) !== path.resolve(expectedMarkdownPath)) {
        throw new TypeError('worker audit evidence paths do not match run identity');
      }
      verifyEvidencePair(
        value.envelope,
        fs.readFileSync(value.evidencePaths.jsonPath, 'utf8'),
        fs.readFileSync(value.evidencePaths.markdownPath, 'utf8'),
      );
      validateEvaluationAgreement(value.evaluation, value.envelope);
      validateMutationResultAgreement(value.mutationResults, value.envelope);
    }
  }
  validateWorkerStdout(value.stdout, expectedStdout(value, request), value.exitCode);
  return value;
}

function assertContractAndSourcesUnchanged(request) {
  assertSourceSetsUnchanged(request.root, request.expectedSourceSets);
  if (fileSha256(path.join(request.root, CONTRACT_PATH)) !== request.expectedContractFingerprint) {
    throw sourceChanged();
  }
}

function assertStagedAuditPairOnly(result, logsDir, reportsDir) {
  const logsState = captureDirectoryState(logsDir);
  const reportsState = captureDirectoryState(reportsDir);
  const jsonName = path.basename(result.evidencePaths.jsonPath);
  const markdownName = path.basename(result.evidencePaths.markdownPath);
  if (canonicalJson(logsState.entries) !== canonicalJson([{
    path: jsonName,
    type: 'file',
    sha256: fileSha256(result.evidencePaths.jsonPath),
  }]) || canonicalJson(reportsState.entries) !== canonicalJson([{
    path: markdownName,
    type: 'file',
    sha256: fileSha256(result.evidencePaths.markdownPath),
  }])) {
    throw new TypeError('worker wrote unexpected audit output');
  }
}

function preparePublishedResult(result, request, outputBefore) {
  validateVisiblePath(request.logsDir, 'logsDir');
  validateVisiblePath(request.reportsDir, 'reportsDir');
  const finalPaths = {
    jsonPath: path.join(request.logsDir, `gateproof-${result.envelope.run_id}.json`),
    markdownPath: path.join(request.reportsDir, `gateproof-${result.envelope.run_id}.md`),
  };
  validateVisiblePath(finalPaths.jsonPath, 'final JSON evidence path');
  validateVisiblePath(finalPaths.markdownPath, 'final Markdown evidence path');
  for (const directory of [request.logsDir, request.reportsDir]) {
    if (!fs.existsSync(directory) || !fs.lstatSync(directory).isDirectory()) {
      throw new TypeError('audit output directory is unavailable');
    }
  }
  if (!pathIsImmediateChild(finalPaths.jsonPath, request.logsDir, '.json')
    || !pathIsImmediateChild(finalPaths.markdownPath, request.reportsDir, '.md')
    || path.resolve(finalPaths.jsonPath) === path.resolve(finalPaths.markdownPath)) {
    throw new TypeError('audit publication path is invalid');
  }
  if (fs.existsSync(finalPaths.jsonPath) || fs.existsSync(finalPaths.markdownPath)) {
    throw new TypeError('audit publication would overwrite an existing artifact');
  }
  if (!outputStateMatches(outputBefore, captureOutputState(request.logsDir, request.reportsDir))) {
    throw new TypeError('audit output changed before publication');
  }
  const published = { ...result, evidencePaths: finalPaths };
  published.stdout = expectedStdout(published, request);
  validateWorkerStdout(published.stdout, published.stdout, published.exitCode);
  return published;
}

function captureStagedPair(result) {
  const jsonText = fs.readFileSync(result.evidencePaths.jsonPath, 'utf8');
  const markdown = fs.readFileSync(result.evidencePaths.markdownPath, 'utf8');
  verifyEvidencePair(result.envelope, jsonText, markdown);
  return { jsonText, markdown };
}

function publishValidatedPair(stagedPair, published) {
  const created = [];
  try {
    created.push(published.evidencePaths.jsonPath);
    try {
      fs.writeFileSync(published.evidencePaths.jsonPath, stagedPair.jsonText, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST') created.pop();
      throw error;
    }
    created.push(published.evidencePaths.markdownPath);
    try {
      fs.writeFileSync(published.evidencePaths.markdownPath, stagedPair.markdown, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST') created.pop();
      throw error;
    }
    return published;
  } catch (error) {
    for (const createdPath of created.reverse()) {
      try {
        fs.unlinkSync(createdPath);
      } catch {
        // The parent still returns HARNESS_ERROR; cleanup failure cannot restore trust.
      }
    }
    throw error;
  }
}

function runFreshWorker(request, { stagingCleanup = fs.rmSync } = {}) {
  const failure = () => workerFailureResult(request);
  let stagingRoot;
  const cleanupStaging = () => {
    if (!stagingRoot) return;
    stagingCleanup(stagingRoot, { recursive: true, force: true });
    stagingRoot = undefined;
  };
  try {
    const outputBefore = captureOutputState(request.logsDir, request.reportsDir);
    const repositoryBefore = captureRepositoryTree(request.root);
    stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-worker-'));
    const stagingLogsDir = path.join(stagingRoot, 'logs');
    const stagingReportsDir = path.join(stagingRoot, 'reports');
    fs.mkdirSync(stagingLogsDir);
    fs.mkdirSync(stagingReportsDir);
    const workerRequest = {
      ...request,
      logsDir: stagingLogsDir,
      reportsDir: stagingReportsDir,
    };
    const child = spawnSync(process.execPath, [path.join(request.root, 'scripts/gateproof/worker.mjs')], {
      cwd: request.root,
      input: JSON.stringify(workerRequest),
      encoding: 'utf8',
      maxBuffer: WORKER_MAX_BUFFER,
    });
    assertContractAndSourcesUnchanged(request);
    assertRepositoryTreeUnchanged(request.root, repositoryBefore);
    if (!outputStateMatches(outputBefore, captureOutputState(request.logsDir, request.reportsDir))
      || child.error
      || child.signal
      || child.status !== 0
      || child.stderr !== '') {
      return failure();
    }
    let response;
    try {
      response = JSON.parse(child.stdout);
    } catch {
      return failure();
    }
    if (!hasExactKeys(response, ['protocolVersion', 'result'])
      || response.protocolVersion !== WORKER_PROTOCOL_VERSION) {
      return failure();
    }
    let result;
    try {
      result = validateWorkerResult(response.result, workerRequest);
      const writesPair = request.mode === 'audit' && [0, 3, 4].includes(result.exitCode);
      if (writesPair) assertStagedAuditPairOnly(result, stagingLogsDir, stagingReportsDir);
      else if (!stagedOutputIsEmpty(stagingLogsDir, stagingReportsDir)) throw new TypeError('worker wrote unexpected evidence');
      if (!writesPair) {
        cleanupStaging();
        return result;
      }
      const published = preparePublishedResult(result, request, outputBefore);
      assertContractAndSourcesUnchanged(request);
      assertRepositoryTreeUnchanged(request.root, repositoryBefore);
      assertStagedAuditPairOnly(result, stagingLogsDir, stagingReportsDir);
      const stagedPair = captureStagedPair(result);
      cleanupStaging();
      assertContractAndSourcesUnchanged(request);
      assertRepositoryTreeUnchanged(request.root, repositoryBefore);
      if (!outputStateMatches(outputBefore, captureOutputState(request.logsDir, request.reportsDir))) {
        throw new TypeError('audit output changed before publication');
      }
      return publishValidatedPair(stagedPair, published);
    } catch {
      return failure();
    }
  } catch {
    return failure();
  } finally {
    if (stagingRoot && fs.existsSync(stagingRoot)) {
      try {
        fs.rmSync(stagingRoot, { recursive: true, force: true });
      } catch {
        // A cleanup exception never escapes the stable RunResult boundary.
      }
    }
  }
}

/** Internal worker entry: execute directly so the worker never recursively spawns. */
export async function runGateProofWorkerRequest(request) {
  const valid = hasExactKeys(request, [
    'protocolVersion',
    'mode',
    'root',
    'logsDir',
    'reportsDir',
    'timestamp',
    'expectedContractFingerprint',
    'expectedSourceSets',
  ])
    && request.protocolVersion === WORKER_PROTOCOL_VERSION
    && isValidMode(request.mode)
    && typeof request.root === 'string'
    && typeof request.logsDir === 'string'
    && typeof request.reportsDir === 'string'
    && typeof request.timestamp === 'string'
    && typeof request.expectedContractFingerprint === 'string'
    && request.expectedSourceSets !== null
    && typeof request.expectedSourceSets === 'object';
  if (!valid) return workerFailureResult(request ?? {});
  try {
    validateVisiblePath(request.root, 'worker root');
    validateVisiblePath(request.logsDir, 'worker logsDir');
    validateVisiblePath(request.reportsDir, 'worker reportsDir');
  } catch {
    return workerFailureResult(request);
  }
  const result = await runGateProofInProcess({
    mode: request.mode,
    root: request.root,
    logsDir: request.logsDir,
    reportsDir: request.reportsDir,
    now: request.timestamp,
  }, {
    executionContext: DEFAULT_EXECUTION_CONTEXT,
    expectedSourceSets: request.expectedSourceSets,
  });
  return normalizeWorkerResult(result, request);
}

/**
 * Run GateProof. Default production/root-dependent execution uses a fresh process.
 * Adapter and mutation injection remain API-only test harness capabilities and are labeled as such.
 */
export async function runGateProof(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }
  const {
    mode,
    now = undefined,
    adapter = undefined,
    mutationSet = undefined,
    stagingCleanup = undefined,
  } = options;
  const root = options.root === undefined ? DEFAULT_ROOT : options.root;
  if (!isValidMode(mode)) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }
  if (stagingCleanup !== undefined && typeof stagingCleanup !== 'function') {
    return contextualize(stopped(EXIT_CODES.INVALID_INPUT), DEFAULT_EXECUTION_CONTEXT);
  }

  let logsDir;
  let reportsDir;
  try {
    validateVisiblePath(root, 'root');
    logsDir = options.logsDir === undefined ? path.join(root, 'logs') : options.logsDir;
    reportsDir = options.reportsDir === undefined
      ? path.join(root, 'reports/generated')
      : options.reportsDir;
    validateVisiblePath(logsDir, 'logsDir');
    validateVisiblePath(reportsDir, 'reportsDir');
  } catch (error) {
    return contextualize(stopped(EXIT_CODES.INVALID_INPUT, { error }), DEFAULT_EXECUTION_CONTEXT);
  }

  const injected = adapter != null || mutationSet != null;
  if (injected) {
    const result = await runGateProofInProcess({ ...options, root, logsDir, reportsDir }, {
      executionContext: INJECTED_EXECUTION_CONTEXT,
    });
    return contextualize(result, INJECTED_EXECUTION_CONTEXT);
  }
  let expectedSourceSets;
  let expectedContractFingerprint;
  let timestamp;
  try {
    assertRootCliMatches(root);
    expectedSourceSets = captureSourceSets(root);
    expectedContractFingerprint = fileSha256(path.join(root, CONTRACT_PATH));
    timestamp = invokeWithSourceCheck(root, expectedSourceSets, () => timestampFrom(now));
    if (fileSha256(path.join(root, CONTRACT_PATH)) !== expectedContractFingerprint) throw sourceChanged();
  } catch (error) {
    const exitCode = error?.code === 'SOURCE_SNAPSHOT_CHANGED'
      ? EXIT_CODES.HARNESS_ERROR
      : error instanceof TypeError
        ? EXIT_CODES.INVALID_INPUT
        : EXIT_CODES.HARNESS_ERROR;
    return contextualize(stopped(exitCode, { error }), DEFAULT_EXECUTION_CONTEXT);
  }

  return runFreshWorker({
    protocolVersion: WORKER_PROTOCOL_VERSION,
    mode,
    root,
    logsDir,
    reportsDir,
    timestamp,
    expectedContractFingerprint,
    expectedSourceSets,
  }, { stagingCleanup: stagingCleanup ?? fs.rmSync });
}

async function runCli(argv) {
  if (argv.length !== 1 || !['--check', '--audit'].includes(argv[0])) {
    process.stderr.write(`${USAGE}\n`);
    return EXIT_CODES.INVALID_INPUT;
  }
  const result = await runGateProof({ mode: argv[0].slice(2) });
  process.stdout.write(result.stdout);
  return result.exitCode;
}

const invokedPath = process.argv[1] ? fs.realpathSync(process.argv[1]) : null;
if (invokedPath && invokedPath === MODULE_PATH) {
  process.exitCode = await runCli(process.argv.slice(2));
}
