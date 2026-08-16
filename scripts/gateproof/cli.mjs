import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
]);
const TRACE_TOLERANCE = 0.0001;
const WORKER_PROTOCOL_VERSION = 1;
const DEFAULT_EXECUTION_CONTEXT = 'default-production-worker';
const INJECTED_EXECUTION_CONTEXT = 'injected-test-harness';
const WORKER_MAX_BUFFER = 64 * 1024 * 1024;
const USAGE = 'Usage: node scripts/gateproof/cli.mjs --check\n       node scripts/gateproof/cli.mjs --audit';

export const EXIT_CODES = Object.freeze({
  NO_DECLARED_VIOLATION_OBSERVED: 0,
  INVALID_INPUT: 2,
  CONTRACT_VIOLATION: 3,
  MUTATION_SURVIVED: 4,
  CONTRACT_DRIFT: 5,
  HARNESS_ERROR: 6,
});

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
      unsettled: [...PRODUCTION_UNSETTLED_FIELDS],
    },
  };
}

function invalidInput(cause) {
  const error = new Error('GateProof input is invalid', { cause });
  error.code = 'INVALID_INPUT';
  return error;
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

function artifactVersion(root, artifactPath, fallbackVersion) {
  const absolute = path.resolve(root, artifactPath);
  if (!fs.existsSync(absolute)) return { version: fallbackVersion, provisional: true };
  const source = fs.readFileSync(absolute, 'utf8');
  const match = /^contract_version:\s*([^\s#]+)\s*(?:#.*)?$/m.exec(source);
  return { version: match?.[1], provisional: false };
}

function linkedVersions(root, contract, fixtureDomain) {
  const recipe = artifactVersion(root, contract.linked_artifacts.recipe, contract.contract_version);
  const card = artifactVersion(root, contract.linked_artifacts.card, contract.contract_version);
  return {
    versions: {
      recipe: recipe.version,
      card: card.version,
      fixture_domain: fixtureDomain,
    },
    provisional: recipe.provisional || card.provisional,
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

function summary({
  contract,
  productionFingerprint,
  executionContext,
  evaluation,
  exitCode,
  boundedConclusion,
  provisionalLinks,
  mutationResults,
  evidencePaths,
}) {
  const lines = [
    `Contract version: ${contract.contract_version}`,
    `Production fingerprint: ${productionFingerprint.slice(0, 12)}`,
    `Execution context: ${executionContext}`,
    ...relationLines(contract, evaluation),
  ];
  if (provisionalLinks) lines.push('Linked recipe/card versions: provisional until Task 8 artifacts exist');
  if (mutationResults) {
    lines.push(...mutationResults.map((result) => `${result.mutation_id}: ${result.state}`));
  }
  if (evidencePaths) {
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
  if (reasons.has('PRODUCTION_VIOLATIONS') || reasons.has('ADAPTER_ERRORS')) {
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
  if (!isValidMode(mode) || typeof root !== 'string' || !root.trim()) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }
  const logsDir = options.logsDir === undefined ? path.join(root, 'logs') : options.logsDir;
  const reportsDir = options.reportsDir === undefined
    ? path.join(root, 'reports/generated')
    : options.reportsDir;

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
    links = linkedVersions(root, contract, cases.definition.fixture_domain);
    drift = invokeWithSourceCheck(root, sourceSets, () => (
      contractApi.checkDrift(contract, implementationDescriptor(runtime.core), links.versions)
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

  const productionFailed = evaluation.violations.length > 0 || evaluation.adapter_errors.length > 0;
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
        provisionalLinks: links.provisional,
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
        ...(links.provisional
          ? ['Linked recipe/card files are scheduled for Task 8; their contract versions are provisional in this Task 7 run.']
          : []),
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
      provisionalLinks: links.provisional,
      mutationResults,
      evidencePaths,
    }),
  };
}

function contextualize(result, executionContext) {
  return { ...result, executionContext };
}

function validWorkerResult(value) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.values(EXIT_CODES).includes(value.exitCode)
    && typeof value.stopCondition === 'string'
    && typeof value.stdout === 'string';
}

function runFreshWorker(request) {
  let child;
  try {
    child = spawnSync(process.execPath, [path.join(request.root, 'scripts/gateproof/worker.mjs')], {
      cwd: request.root,
      input: JSON.stringify(request),
      encoding: 'utf8',
      maxBuffer: WORKER_MAX_BUFFER,
    });
  } catch (error) {
    return contextualize(stopped(EXIT_CODES.HARNESS_ERROR, { error }), DEFAULT_EXECUTION_CONTEXT);
  }
  if (child.error || child.signal || child.status !== 0 || child.stderr !== '') {
    return contextualize(stopped(EXIT_CODES.HARNESS_ERROR, { error: child.error }), DEFAULT_EXECUTION_CONTEXT);
  }
  let response;
  try {
    response = JSON.parse(child.stdout);
  } catch (error) {
    return contextualize(stopped(EXIT_CODES.HARNESS_ERROR, { error }), DEFAULT_EXECUTION_CONTEXT);
  }
  if (response?.protocolVersion !== WORKER_PROTOCOL_VERSION || !validWorkerResult(response.result)) {
    return contextualize(stopped(EXIT_CODES.HARNESS_ERROR), DEFAULT_EXECUTION_CONTEXT);
  }
  return contextualize(response.result, DEFAULT_EXECUTION_CONTEXT);
}

/** Internal worker entry: execute directly so the worker never recursively spawns. */
export async function runGateProofWorkerRequest(request) {
  const valid = request !== null
    && typeof request === 'object'
    && !Array.isArray(request)
    && request.protocolVersion === WORKER_PROTOCOL_VERSION
    && typeof request.timestamp === 'string'
    && request.expectedSourceSets !== null
    && typeof request.expectedSourceSets === 'object';
  if (!valid) return contextualize(stopped(EXIT_CODES.HARNESS_ERROR), DEFAULT_EXECUTION_CONTEXT);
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
  return contextualize(result, DEFAULT_EXECUTION_CONTEXT);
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
  } = options;
  const root = options.root === undefined ? DEFAULT_ROOT : options.root;
  if (!isValidMode(mode) || typeof root !== 'string' || !root.trim()) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }

  const injected = adapter != null || mutationSet != null;
  if (injected) {
    const result = await runGateProofInProcess(options, {
      executionContext: INJECTED_EXECUTION_CONTEXT,
    });
    return contextualize(result, INJECTED_EXECUTION_CONTEXT);
  }

  const logsDir = options.logsDir === undefined ? path.join(root, 'logs') : options.logsDir;
  const reportsDir = options.reportsDir === undefined
    ? path.join(root, 'reports/generated')
    : options.reportsDir;
  let expectedSourceSets;
  let timestamp;
  try {
    assertRootCliMatches(root);
    expectedSourceSets = captureSourceSets(root);
    timestamp = invokeWithSourceCheck(root, expectedSourceSets, () => timestampFrom(now));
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
    expectedSourceSets,
  });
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
