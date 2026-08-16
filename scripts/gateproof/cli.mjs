import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { BOUNDED_CONCLUSION, buildEvidence, writeEvidencePair } from './audit.mjs';
import { generateCases } from './cases.mjs';
import {
  checkDrift,
  fingerprintSourceSet,
  validateContract,
} from './contract.mjs';
import { evaluateAdapter } from './invariants.mjs';
import { MUTATIONS, runMutationChallenge } from './mutations.mjs';
import {
  CONFIG,
  CONTRACT_VERSION,
  scoreRoles,
} from '../score/role-scorer-core.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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
]);
const PRODUCTION_UNSETTLED_FIELDS = Object.freeze([
  'weights.role_quality',
  'consider_floor',
  'gate_zero',
]);
const TRACE_TOLERANCE = 0.0001;
const USAGE = 'Usage: node scripts/gateproof/cli.mjs --check\n       node scripts/gateproof/cli.mjs --audit';

export const EXIT_CODES = Object.freeze({
  NO_DECLARED_VIOLATION_OBSERVED: 0,
  INVALID_INPUT: 2,
  CONTRACT_VIOLATION: 3,
  MUTATION_SURVIVED: 4,
  CONTRACT_DRIFT: 5,
  HARNESS_ERROR: 6,
});

function productionAdapter({ roles, profile }) {
  return { roles: scoreRoles(roles, profile) };
}
productionAdapter.adapter_id = 'production-role-scorer';

function implementationDescriptor() {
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

function readContract(root) {
  const source = fs.readFileSync(path.join(root, CONTRACT_PATH), 'utf8');
  return validateContract(JSON.parse(source));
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

function summary({ contract, productionFingerprint, evaluation, exitCode, provisionalLinks, mutationResults, evidencePaths }) {
  const lines = [
    `Contract version: ${contract.contract_version}`,
    `Production fingerprint: ${productionFingerprint.slice(0, 12)}`,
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
  if (exitCode === EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED) lines.push(BOUNDED_CONCLUSION);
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

/** Run GateProof with API-only dependency injection and no ambient output writes in check mode. */
export function runGateProof({
  mode,
  root = DEFAULT_ROOT,
  logsDir = path.join(root, 'logs'),
  reportsDir = path.join(root, 'reports/generated'),
  now = undefined,
  adapter = productionAdapter,
  mutationSet = MUTATIONS,
} = {}) {
  if (!isValidMode(mode) || typeof root !== 'string' || !root.trim()) {
    return stopped(EXIT_CODES.INVALID_INPUT);
  }

  let contract;
  let timestamp;
  let cases;
  try {
    contract = readContract(root);
    timestamp = timestampFrom(now);
    cases = generateCases(contract);
  } catch (error) {
    return stopped(EXIT_CODES.INVALID_INPUT, { error });
  }

  let links;
  let drift;
  try {
    links = linkedVersions(root, contract, cases.definition.fixture_domain);
    drift = checkDrift(contract, implementationDescriptor(), links.versions);
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { error });
  }
  if (!drift.ok) return stopped(EXIT_CODES.CONTRACT_DRIFT, { contract, drift });

  let sourceSets;
  let evaluation;
  try {
    sourceSets = {
      production: fingerprintSourceSet(root, PRODUCTION_SOURCE_PATHS),
      verifier: fingerprintSourceSet(root, VERIFIER_SOURCE_PATHS),
    };
    evaluation = evaluateAdapter({ contract, cases, adapter });
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { contract, drift, error });
  }

  const productionFailed = evaluation.violations.length > 0 || evaluation.adapter_errors.length > 0;
  if (mode === 'check') {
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
        evaluation,
        exitCode,
        provisionalLinks: links.provisional,
      }),
    };
  }

  let mutationResults;
  try {
    mutationResults = runMutationChallenge({ contract, cases, mutations: mutationSet });
  } catch (error) {
    return stopped(EXIT_CODES.HARNESS_ERROR, { contract, drift, evaluation, sourceSets, error });
  }
  const mutationSurvived = mutationResults.some((result) => result.state === 'survived');
  const exitCode = productionFailed
    ? EXIT_CODES.CONTRACT_VIOLATION
    : mutationSurvived ? EXIT_CODES.MUTATION_SURVIVED : EXIT_CODES.NO_DECLARED_VIOLATION_OBSERVED;
  const stopCondition = exitCode === 0
    ? 'NO_DECLARED_VIOLATION_OBSERVED'
    : exitCode === 3 ? 'CONTRACT_VIOLATION' : 'MUTATION_SURVIVED';

  let envelope;
  let evidencePaths;
  try {
    envelope = buildEvidence({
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
      options: { mode: 'audit', mutation_challenge: true },
      warnings: links.provisional
        ? ['Linked recipe/card files are scheduled for Task 8; their contract versions are provisional in this Task 7 run.']
        : [],
      untested_areas: [],
      stop_condition: stopCondition,
      exit_code: exitCode,
      trace_tolerance: TRACE_TOLERANCE,
    });
    evidencePaths = writeEvidencePair(envelope, { logsDir, reportsDir });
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
      evaluation,
      exitCode,
      provisionalLinks: links.provisional,
      mutationResults,
      evidencePaths,
    }),
  };
}

function runCli(argv) {
  if (argv.length !== 1 || !['--check', '--audit'].includes(argv[0])) {
    process.stderr.write(`${USAGE}\n`);
    return EXIT_CODES.INVALID_INPUT;
  }
  const result = runGateProof({ mode: argv[0].slice(2) });
  process.stdout.write(result.stdout);
  return result.exitCode;
}

const invokedPath = process.argv[1] ? fs.realpathSync(process.argv[1]) : null;
const modulePath = fs.realpathSync(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath === modulePath) {
  process.exitCode = runCli(process.argv.slice(2));
}
