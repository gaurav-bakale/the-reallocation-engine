import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canonicalJson,
  compareUtf8,
  deriveSnapshotClassificationRegistry,
  reconcileSnapshotClassification,
  sha256,
  validateContract,
} from './contract.mjs';
import { selectCanonicalCounterexample } from './mutations.mjs';

export const BOUNDED_CONCLUSION = 'No declared contract violation was observed over this recorded run domain.';

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const GIT_COMMIT_PATTERN = /^[a-f0-9]{40,64}$/;
const MAX_EVIDENCE_TEXT_LENGTH = 4096;
const CONTROL_OR_LINE_SEPARATOR_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const FORMAT_CONTROL_PATTERN = /\p{Cf}/u;
const FORBIDDEN_ASSURANCE_PATTERN = /\b(?:universal(?:ly)?[\s_-]+(?:correct|safe|valid)|global(?:ly)?[\s_-]+(?:safe|safety)|legal(?:ly)?[\s_-]+(?:valid|validity)|fully[\s_-]+verified|adequately[\s_-]+tested|complete[\s_-]+assurance|(?:assured|proven|guaranteed|certified)[\s_-]+(?:correct|safe|valid)|based[\s_-]+on[\s_-]+true[\s_-]+upstream[\s_-]+evidence|(?:the[\s_-]+)?scorer[\s_-]+is[\s_-]+safe)\b/i;
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLEAN_STOP_CONDITION = 'NO_DECLARED_VIOLATION_OBSERVED';
const MANDATORY_UNTESTED_AREAS = Object.freeze([
  'Truth of supplied upstream posting-liveness evidence.',
  'Legal correctness of a real visa timeline.',
  'Human adequacy judgment for this assurance case.',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidEnvelopeSchema(label) {
  const error = new TypeError(`${label} does not match the exact GateProof evidence schema`);
  error.code = 'INVALID_ENVELOPE_SCHEMA';
  error.field = label;
  return error;
}

function schemaObject(value, required, optional, label) {
  if (!isPlainObject(value)) throw invalidEnvelopeSchema(label);
  const allowed = new Set([...required, ...optional]);
  if (required.some((key) => !Object.hasOwn(value, key))
    || Object.keys(value).some((key) => !allowed.has(key))) {
    throw invalidEnvelopeSchema(label);
  }
  return value;
}

function schemaArray(value, label) {
  if (!Array.isArray(value)) throw invalidEnvelopeSchema(label);
  return value;
}

function validateMemberCoverageSchema(value, label) {
  schemaObject(value, ['denominator', 'members'], [], label);
}

function validateRatioCoverageSchema(value, label) {
  schemaObject(value, ['numerator', 'denominator', 'members'], [], label);
}

function validateDeclaredCoverageSchema(value, label) {
  schemaObject(value, ['denominator', 'members', 'missing_members', 'complete'], [], label);
}

function validateObservedDecisionSchema(value, label) {
  schemaObject(value, ['error_code', 'composite', 'machine_recommendation'], [], label);
}

function validateViolationObservedSchema(value, ruleId, label) {
  if (ruleId === 'G9') {
    schemaArray(value, label);
    if (value.some((item) => typeof item !== 'string')) throw invalidEnvelopeSchema(label);
    return;
  }
  const keysByRule = {
    G1: ['error_code', 'composite', 'machine_recommendation'],
    G2: ['error_code', 'machine_recommendation'],
    G4: ['base_composite', 'transformed_composite'],
    G5: ['base_error_code', 'transformed_error_code'],
    G6: ['changed_factor'],
    G7: ['error_code'],
    G8: ['error_code'],
    G10: ['first_error_code', 'second_error_code'],
  };
  if (ruleId === 'G3') {
    schemaObject(value, ['base', 'transformed'], [], label);
    validateObservedDecisionSchema(value.base, `${label}.base`);
    validateObservedDecisionSchema(value.transformed, `${label}.transformed`);
    return;
  }
  if (!Object.hasOwn(keysByRule, ruleId)) throw invalidEnvelopeSchema(label);
  schemaObject(value, keysByRule[ruleId], [], label);
}

function validateViolationSchema(value, label, { mutation = false } = {}) {
  schemaObject(
    value,
    ['rule_id', 'case_id', 'detail'],
    [
      'observed',
      'changed_field_count',
      'fixture_class',
      'value_class',
      'role_id',
      'declared_domain',
      ...(mutation ? ['mutation_id', 'error_code'] : []),
    ],
    label,
  );
  if (Object.hasOwn(value, 'observed')) {
    validateViolationObservedSchema(value.observed, value.rule_id, `${label}.observed`);
  }
}

function validateEvidenceEnvelopeSchema(envelope) {
  schemaObject(envelope, [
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
  ], [], 'envelope');
  validateContract(envelope.contract);

  schemaObject(envelope.fingerprints, [
    'contract',
    'production_source_set',
    'verifier_source_set',
    'implementation_snapshot',
    'fixture_domain',
    'generated_case_definition',
    'mutation_witness_domain',
  ], [], 'envelope.fingerprints');

  schemaObject(envelope.source_sets, ['production', 'verifier'], [], 'envelope.source_sets');
  for (const name of ['production', 'verifier']) {
    const sourceSetRecord = schemaObject(
      envelope.source_sets[name],
      ['manifest', 'coverage', 'fingerprint'],
      [],
      `envelope.source_sets.${name}`,
    );
    schemaArray(sourceSetRecord.manifest, `envelope.source_sets.${name}.manifest`).forEach((entry, index) => {
      schemaObject(entry, ['path', 'sha256'], [], `envelope.source_sets.${name}.manifest[${index}]`);
    });
    validateMemberCoverageSchema(sourceSetRecord.coverage, `envelope.source_sets.${name}.coverage`);
  }

  const caseDefinition = schemaObject(
    envelope.case_definition,
    ['definition', 'base_domain', 'relation_domain', 'snapshot_domain', 'mutation_witness_domain'],
    [],
    'envelope.case_definition',
  );
  const definition = schemaObject(
    caseDefinition.definition,
    ['fixture_domain', 'transformation_order', 'counterexample_classification_fingerprint', 'fingerprint'],
    [
      'representative_values',
      'recommendation_boundaries',
      'boundary_allocation_order',
      'named_fixture_fingerprint',
      'snapshot_classification_order',
      'snapshot_classification_cases',
    ],
    'envelope.case_definition.definition',
  );
  if (Object.hasOwn(definition, 'representative_values')) {
    schemaObject(
      definition.representative_values,
      ['votes', 'gates', 'invalid_classes'],
      [],
      'envelope.case_definition.definition.representative_values',
    );
  }
  if (Object.hasOwn(definition, 'recommendation_boundaries')) {
    schemaArray(
      definition.recommendation_boundaries,
      'envelope.case_definition.definition.recommendation_boundaries',
    ).forEach((boundary, index) => {
      schemaObject(
        boundary,
        ['boundary_id', 'composite'],
        [],
        `envelope.case_definition.definition.recommendation_boundaries[${index}]`,
      );
    });
  }
  if (Object.hasOwn(definition, 'snapshot_classification_cases')) {
    schemaArray(
      definition.snapshot_classification_cases,
      'envelope.case_definition.definition.snapshot_classification_cases',
    ).forEach((item, index) => {
      schemaObject(
        item,
        [
          'snapshot_id',
          'snapshot_field',
          'position',
          'target_composite',
          'expected_machine_recommendation',
          'role_id',
          'liveness_factor',
          'timeline_factor',
        ],
        [],
        `envelope.case_definition.definition.snapshot_classification_cases[${index}]`,
      );
    });
  }
  validateMemberCoverageSchema(caseDefinition.base_domain, 'envelope.case_definition.base_domain');
  validateMemberCoverageSchema(caseDefinition.relation_domain, 'envelope.case_definition.relation_domain');
  validateMemberCoverageSchema(caseDefinition.snapshot_domain, 'envelope.case_definition.snapshot_domain');
  const witnessDomain = schemaObject(
    caseDefinition.mutation_witness_domain,
    ['denominator', 'members', 'records', 'fingerprint'],
    [],
    'envelope.case_definition.mutation_witness_domain',
  );
  schemaArray(witnessDomain.records, 'envelope.case_definition.mutation_witness_domain.records')
    .forEach((record, index) => {
      schemaObject(record, [
        'rule_id',
        'case_id',
        'changed_fields',
        'changed_field_count',
        'fixture_class',
        'value_class',
        'role_id',
      ], [], `envelope.case_definition.mutation_witness_domain.records[${index}]`);
    });

  schemaArray(envelope.relations, 'envelope.relations').forEach((relation, relationIndex) => {
    schemaObject(relation, [
      'rule_id',
      'evidence_level',
      'relation',
      'observations',
      'held',
      'violated',
      'observation_members',
      'expected_observation_members',
      'coverage',
    ], [], `envelope.relations[${relationIndex}]`);
    schemaArray(relation.observations, `envelope.relations[${relationIndex}].observations`)
      .forEach((observation, observationIndex) => {
        schemaObject(
          observation,
          ['rule_id', 'case_id', 'status'],
          ['detail'],
          `envelope.relations[${relationIndex}].observations[${observationIndex}]`,
        );
      });
    validateRatioCoverageSchema(relation.held, `envelope.relations[${relationIndex}].held`);
    validateRatioCoverageSchema(relation.violated, `envelope.relations[${relationIndex}].violated`);
    schemaObject(
      relation.coverage,
      ['complete', 'missing_members', 'unexpected_members'],
      [],
      `envelope.relations[${relationIndex}].coverage`,
    );
  });

  const snapshotClassification = schemaObject(
    envelope.snapshot_classification,
    [
      'evidence_level',
      'observations',
      'held',
      'violated',
      'observation_members',
      'expected_observation_members',
      'coverage',
    ],
    [],
    'envelope.snapshot_classification',
  );
  schemaArray(snapshotClassification.observations, 'envelope.snapshot_classification.observations')
    .forEach((observation, index) => {
      schemaObject(observation, [
        'snapshot_id',
        'snapshot_field',
        'position',
        'expected_composite',
        'observed_composite',
        'expected_machine_recommendation',
        'observed_machine_recommendation',
        'status',
      ], [], `envelope.snapshot_classification.observations[${index}]`);
    });
  validateRatioCoverageSchema(snapshotClassification.held, 'envelope.snapshot_classification.held');
  validateRatioCoverageSchema(snapshotClassification.violated, 'envelope.snapshot_classification.violated');
  schemaObject(
    snapshotClassification.coverage,
    ['complete', 'missing_members', 'unexpected_members'],
    [],
    'envelope.snapshot_classification.coverage',
  );

  const validation = schemaObject(
    envelope.validation,
    ['observations', 'exercised', 'classes', 'reconciliation'],
    [],
    'envelope.validation',
  );
  const validateValidationObservation = (observation, label) => {
    schemaObject(
      observation,
      ['rule_id', 'case_id', 'validation_class', 'error_code'],
      ['required_gate'],
      label,
    );
  };
  schemaArray(validation.observations, 'envelope.validation.observations')
    .forEach((observation, index) => validateValidationObservation(
      observation,
      `envelope.validation.observations[${index}]`,
    ));
  validateMemberCoverageSchema(validation.exercised, 'envelope.validation.exercised');
  schemaArray(validation.classes, 'envelope.validation.classes').forEach((item, classIndex) => {
    schemaObject(
      item,
      ['validation_class', 'observations', 'exercised', 'responses'],
      [],
      `envelope.validation.classes[${classIndex}]`,
    );
    schemaArray(item.observations, `envelope.validation.classes[${classIndex}].observations`)
      .forEach((observation, observationIndex) => validateValidationObservation(
        observation,
        `envelope.validation.classes[${classIndex}].observations[${observationIndex}]`,
      ));
    validateMemberCoverageSchema(item.exercised, `envelope.validation.classes[${classIndex}].exercised`);
    validateMemberCoverageSchema(item.responses, `envelope.validation.classes[${classIndex}].responses`);
  });
  const reconciliation = schemaObject(
    validation.reconciliation,
    ['complete', 'expected', 'passed', 'failures'],
    [],
    'envelope.validation.reconciliation',
  );
  validateMemberCoverageSchema(reconciliation.expected, 'envelope.validation.reconciliation.expected');
  validateRatioCoverageSchema(reconciliation.passed, 'envelope.validation.reconciliation.passed');
  schemaArray(reconciliation.failures, 'envelope.validation.reconciliation.failures')
    .forEach((failure, index) => {
      schemaObject(
        failure,
        ['rule_id', 'case_id', 'reasons'],
        ['validation_class', 'required_gate'],
        `envelope.validation.reconciliation.failures[${index}]`,
      );
    });

  schemaArray(envelope.violations, 'envelope.violations')
    .forEach((violation, index) => validateViolationSchema(violation, `envelope.violations[${index}]`));
  validateMemberCoverageSchema(envelope.violation_summary, 'envelope.violation_summary');
  schemaArray(envelope.adapter_errors, 'envelope.adapter_errors').forEach((error, index) => {
    schemaObject(error, ['rule_id', 'case_id', 'error_code'], [], `envelope.adapter_errors[${index}]`);
  });
  validateMemberCoverageSchema(envelope.adapter_error_summary, 'envelope.adapter_error_summary');

  const mutations = schemaObject(envelope.mutations, [
    'results',
    'result_coverage',
    'declared_coverage',
    'summary',
    'mutation_violation_review',
    'semantic_mutation_violations',
    'mutation_evidence_errors',
  ], [], 'envelope.mutations');
  schemaArray(mutations.results, 'envelope.mutations.results').forEach((result, resultIndex) => {
    schemaObject(
      result,
      ['mutation_id', 'state', 'targeted_rules', 'violations', 'counterexample'],
      [],
      `envelope.mutations.results[${resultIndex}]`,
    );
    schemaArray(result.violations, `envelope.mutations.results[${resultIndex}].violations`)
      .forEach((violation, violationIndex) => validateViolationSchema(
        violation,
        `envelope.mutations.results[${resultIndex}].violations[${violationIndex}]`,
        { mutation: true },
      ));
    if (result.counterexample !== null) {
      validateViolationSchema(
        result.counterexample,
        `envelope.mutations.results[${resultIndex}].counterexample`,
        { mutation: true },
      );
    }
  });
  validateMemberCoverageSchema(mutations.result_coverage, 'envelope.mutations.result_coverage');
  validateDeclaredCoverageSchema(mutations.declared_coverage, 'envelope.mutations.declared_coverage');
  schemaObject(
    mutations.summary,
    ['numerator', 'denominator', 'members', 'survivors'],
    [],
    'envelope.mutations.summary',
  );
  validateMemberCoverageSchema(mutations.mutation_violation_review, 'envelope.mutations.mutation_violation_review');
  validateMemberCoverageSchema(mutations.semantic_mutation_violations, 'envelope.mutations.semantic_mutation_violations');
  schemaArray(mutations.mutation_evidence_errors, 'envelope.mutations.mutation_evidence_errors')
    .forEach((error, index) => {
      schemaObject(error, [
        'mutation_id',
        'violation_index',
        'rule_id',
        'case_id',
        'error_codes',
        'reasons',
      ], [], `envelope.mutations.mutation_evidence_errors[${index}]`);
    });
  schemaArray(envelope.counterexamples, 'envelope.counterexamples')
    .forEach((counterexample, index) => validateViolationSchema(
      counterexample,
      `envelope.counterexamples[${index}]`,
      { mutation: true },
    ));

  schemaObject(
    envelope.trace_reconciliation,
    ['tolerance', 'held', 'violated', 'observation_members'],
    [],
    'envelope.trace_reconciliation',
  );
  validateRatioCoverageSchema(envelope.trace_reconciliation.held, 'envelope.trace_reconciliation.held');
  validateRatioCoverageSchema(envelope.trace_reconciliation.violated, 'envelope.trace_reconciliation.violated');
  schemaObject(envelope.environment, ['node_version', 'platform', 'arch'], [], 'envelope.environment');
  const gitKeys = envelope.git?.available === false
    ? ['available', 'commit', 'tracked_worktree_state', 'changed_paths', 'reason']
    : ['available', 'commit', 'tracked_worktree_state', 'changed_paths'];
  schemaObject(envelope.git, gitKeys, [], 'envelope.git');
  schemaObject(envelope.options, ['mode', 'mutation_challenge'], ['execution_context'], 'envelope.options');

  const outcome = schemaObject(
    envelope.outcome,
    ['status', 'failure_reasons', 'relation_coverage', 'mutation_coverage'],
    [],
    'envelope.outcome',
  );
  schemaObject(
    outcome.relation_coverage,
    ['numerator', 'denominator', 'members', 'missing_members'],
    [],
    'envelope.outcome.relation_coverage',
  );
  validateDeclaredCoverageSchema(outcome.mutation_coverage, 'envelope.outcome.mutation_coverage');
  schemaObject(envelope.human_attestation, ['status', 'owner'], [], 'envelope.human_attestation');
}

function invalidEvidenceText(field, reason) {
  const error = new TypeError(`${field} contains invalid evidence text: ${reason}`);
  error.code = 'INVALID_EVIDENCE_TEXT';
  error.reason = reason;
  error.field = field;
  return error;
}

function validateEvidenceText(value, field) {
  const safelyNormalized = value.normalize('NFKC');
  if (FORMAT_CONTROL_PATTERN.test(value)) {
    throw invalidEvidenceText(field, 'FORMAT_CONTROL');
  }
  if (CONTROL_OR_LINE_SEPARATOR_PATTERN.test(value)) {
    throw invalidEvidenceText(field, 'CONTROL_CHARACTER');
  }
  if ([...value].length > MAX_EVIDENCE_TEXT_LENGTH) {
    throw invalidEvidenceText(field, 'TEXT_TOO_LONG');
  }
  if (FORBIDDEN_ASSURANCE_PATTERN.test(safelyNormalized)) {
    throw invalidEvidenceText(field, 'FORBIDDEN_ASSURANCE_CLAIM');
  }
  return value;
}

function validateJsonEvidenceText(value, label, seen = new WeakSet()) {
  if (typeof value === 'string') {
    validateEvidenceText(value, label);
    return;
  }
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateJsonEvidenceText(item, `${label}[${index}]`, seen));
    return;
  }
  Object.entries(value).forEach(([key, item], index) => {
    validateEvidenceText(key, `${label} key[${index}]`);
    validateJsonEvidenceText(item, `${label}.${key}`, seen);
  });
}

function requireString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} must be a nonblank string`);
  return validateEvidenceText(value, label);
}

function requireArray(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function requireNonEmptyArray(value, label) {
  const result = requireArray(value, label);
  if (result.length === 0) throw new TypeError(`${label} must not be empty`);
  return result;
}

function requireFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
  return value;
}

function cloneCanonical(value) {
  return JSON.parse(canonicalJson(value));
}

function compareRecords(left, right) {
  return compareUtf8(canonicalJson(left), canonicalJson(right));
}

function canonicalRepositoryPath(value, label) {
  const sourcePath = requireString(value, label);
  const normalized = path.posix.normalize(sourcePath);
  const absolute = path.resolve(REPOSITORY_ROOT, normalized);
  const relative = path.relative(REPOSITORY_ROOT, absolute);
  const escapesRoot = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (sourcePath.includes('\\')
    || path.posix.isAbsolute(sourcePath)
    || path.win32.isAbsolute(sourcePath)
    || normalized === '.'
    || normalized !== sourcePath
    || escapesRoot) {
    throw new TypeError(`${label} must be a canonical repository-relative path: ${sourcePath}`);
  }
  return normalized;
}

function coverage(items, member, label, { nonEmpty = false } = {}) {
  const members = items.map((item, index) => requireString(member(item, index), `${label}[${index}] member`));
  if (nonEmpty && members.length === 0) throw new TypeError(`${label} must not be empty`);
  if (new Set(members).size !== members.length) throw new TypeError(`${label} members must be unique`);
  return { denominator: members.length, members };
}

function recordMember(item) {
  return `${item.rule_id}:${item.case_id}`;
}

function sourceSet(entries, label) {
  const manifest = requireNonEmptyArray(entries, `${label} source manifest`).map((entry, index) => {
    if (!isPlainObject(entry)) throw new TypeError(`${label} source manifest entry ${index} must be an object`);
    const sourcePath = canonicalRepositoryPath(entry.path, `${label} source path`);
    if (!SHA256_PATTERN.test(entry.sha256)) throw new TypeError(`${label} source sha256 must be lowercase hexadecimal`);
    return { path: sourcePath, sha256: entry.sha256 };
  }).sort((left, right) => compareUtf8(left.path, right.path));
  const paths = manifest.map((entry) => entry.path);
  if (new Set(paths).size !== paths.length) throw new TypeError(`${label} source paths must be logically unique`);
  return {
    manifest,
    coverage: { denominator: manifest.length, members: paths },
    fingerprint: sha256(manifest),
  };
}

function timestampSlug(timestamp) {
  const parsed = new Date(requireString(timestamp, 'timestamp'));
  if (Number.isNaN(parsed.getTime())) throw new TypeError('timestamp must be a valid UTC timestamp');
  const normalized = parsed.toISOString();
  if (normalized !== timestamp) throw new TypeError('timestamp must be a canonical UTC ISO timestamp');
  return normalized.replaceAll('-', '').replaceAll(':', '').replace('.000', '');
}

function namedCoverage(items, key, label) {
  const members = items.map((item, index) => requireString(item?.[key], `${label}[${index}].${key}`));
  if (new Set(members).size !== members.length) throw new TypeError(`${label} member identifiers must be unique`);
  return { denominator: members.length, members };
}

function expectedObservationMembers(ruleId, cases) {
  if (/^G[1-8]$/.test(ruleId)) {
    return cases.pairs.filter((pair) => pair.relation_id === ruleId).map((pair) => pair.pair_id).sort();
  }
  if (ruleId === 'G9') return cases.base.map((role) => `G9:${role.role_id}`).sort();
  if (ruleId === 'G10') return ['G10:identical-domain-replay'];
  return [];
}

function changedLeaves(left, right, prefix = '') {
  if (Object.is(left, right)) return [];
  if (Array.isArray(left) && Array.isArray(right)) {
    const changes = [];
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      changes.push(...changedLeaves(left[index], right[index], `${prefix}[${index}]`));
    }
    return changes;
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const changes = [];
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort(compareUtf8);
    for (const key of keys) {
      if (key === 'role_id') continue;
      changes.push(...changedLeaves(left[key], right[key], prefix ? `${prefix}.${key}` : key));
    }
    return changes;
  }
  return [prefix || '$'];
}

function roleIds(value) {
  if (Array.isArray(value)) return value.flatMap(roleIds);
  if (!isPlainObject(value)) return [];
  return typeof value.role_id === 'string' && value.role_id.trim() ? [value.role_id] : [];
}

function normalizeMutationWitnessDomain(value) {
  const records = requireNonEmptyArray(value?.records, 'mutation witness records').map((item, index) => {
    if (!isPlainObject(item)) throw new TypeError(`mutation witness records[${index}] must be an object`);
    const ruleId = requireString(item.rule_id, `mutation witness records[${index}].rule_id`);
    const caseId = requireString(item.case_id, `mutation witness records[${index}].case_id`);
    if (!/^G(?:[1-9]|10)$/.test(ruleId)) throw new TypeError(`unknown mutation witness rule: ${ruleId}`);
    if (ruleId !== 'G10' && !caseId.startsWith(`${ruleId}:`)) {
      throw new TypeError(`pair relation must match case identifier: ${ruleId} / ${caseId}`);
    }
    const changedFields = requireArray(item.changed_fields, `mutation witness records[${index}].changed_fields`)
      .map((field, fieldIndex) => requireString(field, `mutation witness records[${index}].changed_fields[${fieldIndex}]`));
    if (new Set(changedFields).size !== changedFields.length) {
      throw new TypeError(`mutation witness changed fields must be unique: ${ruleId}:${caseId}`);
    }
    if (item.changed_field_count !== changedFields.length) {
      throw new TypeError(`mutation witness changed-field count mismatch: ${ruleId}:${caseId}`);
    }
    if (!['named', 'generated'].includes(item.fixture_class)) {
      throw new TypeError(`mutation witness fixture class is invalid: ${ruleId}:${caseId}`);
    }
    if (!['boundary', 'interior'].includes(item.value_class)) {
      throw new TypeError(`mutation witness value class is invalid: ${ruleId}:${caseId}`);
    }
    return {
      rule_id: ruleId,
      case_id: caseId,
      changed_fields: changedFields,
      changed_field_count: changedFields.length,
      fixture_class: item.fixture_class,
      value_class: item.value_class,
      role_id: requireString(item.role_id, `mutation witness records[${index}].role_id`),
    };
  });
  coverage(records, (item) => `${item.rule_id}:${item.case_id}`, 'mutation witness records');
  const members = records.map((item) => `${item.rule_id}:${item.case_id}`);
  const normalized = {
    denominator: records.length,
    members,
    records,
    fingerprint: sha256(records),
  };
  if (value.denominator !== normalized.denominator
    || canonicalJson(value.members) !== canonicalJson(normalized.members)
    || value.fingerprint !== normalized.fingerprint) {
    throw new TypeError('mutation witness domain summary mismatch');
  }
  return normalized;
}

function buildMutationWitnessDomain(cases) {
  const records = [];
  for (const [index, pair] of requireNonEmptyArray(cases.pairs, 'cases.pairs').entries()) {
    if (!isPlainObject(pair)) throw new TypeError(`cases.pairs[${index}] must be an object`);
    const ruleId = requireString(pair.relation_id, `cases.pairs[${index}].relation_id`);
    const caseId = requireString(pair.pair_id, `cases.pairs[${index}].pair_id`);
    if (!caseId.startsWith(`${ruleId}:`)) throw new TypeError(`pair relation must match case identifier: ${ruleId} / ${caseId}`);
    const identifiers = [...new Set(roleIds(pair.base))].sort(compareUtf8);
    const changedFields = changedLeaves(pair.base, pair.transformed);
    records.push({
      rule_id: ruleId,
      case_id: caseId,
      changed_fields: changedFields,
      changed_field_count: changedFields.length,
      fixture_class: pair.fixture_class,
      value_class: pair.value_class,
      role_id: identifiers[0] ?? caseId,
    });
  }
  for (const [index, role] of requireNonEmptyArray(cases.base, 'cases.base').entries()) {
    if (!isPlainObject(role)) throw new TypeError(`cases.base[${index}] must be an object`);
    const roleId = requireString(role.role_id, `cases.base[${index}].role_id`);
    const metadata = cases.base_metadata?.[roleId] ?? {};
    records.push({
      rule_id: 'G9',
      case_id: `G9:${roleId}`,
      changed_fields: [],
      changed_field_count: 0,
      fixture_class: metadata.fixture_class ?? 'generated',
      value_class: metadata.value_class ?? 'interior',
      role_id: roleId,
    });
  }
  records.push({
    rule_id: 'G10',
    case_id: 'G10:identical-domain-replay',
    changed_fields: [],
    changed_field_count: 0,
    fixture_class: 'generated',
    value_class: 'interior',
    role_id: 'G10:identical-domain-replay',
  });
  return normalizeMutationWitnessDomain({
    denominator: records.length,
    members: records.map((item) => `${item.rule_id}:${item.case_id}`),
    records,
    fingerprint: sha256(records),
  });
}

function counterexampleClassificationFingerprint(witnessDomain) {
  return sha256({
    base: witnessDomain.records.filter((item) => item.rule_id === 'G9').map((item) => ({
      role_id: item.role_id,
      fixture_class: item.fixture_class,
      value_class: item.value_class,
    })),
    pairs: witnessDomain.records.filter((item) => /^G[1-8]$/.test(item.rule_id)).map((item) => ({
      pair_id: item.case_id,
      fixture_class: item.fixture_class,
      value_class: item.value_class,
    })),
  });
}

function buildRelations(contract, evaluation, cases) {
  const declaredRuleIds = new Set(contract.rules.map((rule) => rule.id));
  const observations = requireArray(evaluation.observations, 'evaluation.observations')
    .map((item, index) => {
      if (!isPlainObject(item)) throw new TypeError(`evaluation.observations[${index}] must be an object`);
      requireString(item.rule_id, `evaluation.observations[${index}].rule_id`);
      requireString(item.case_id, `evaluation.observations[${index}].case_id`);
      if (!declaredRuleIds.has(item.rule_id)) throw new TypeError(`unknown observation rule: ${item.rule_id}`);
      if (!['held', 'violated'].includes(item.status)) throw new TypeError(`unknown observation status: ${item.status}`);
      return cloneCanonical(item);
    })
    .sort((left, right) => compareUtf8(left.rule_id.padStart(3, '0'), right.rule_id.padStart(3, '0'))
      || compareUtf8(left.case_id, right.case_id));
  coverage(observations, recordMember, 'relation observations');
  return contract.rules.map((rule) => {
    const stored = observations.filter((item) => item.rule_id === rule.id);
    const members = namedCoverage(stored, 'case_id', `${rule.id} observations`).members;
    const expectedMembers = expectedObservationMembers(rule.id, cases);
    const expectedSet = new Set(expectedMembers);
    const observedSet = new Set(members);
    const missingMembers = expectedMembers.filter((item) => !observedSet.has(item));
    const unexpectedMembers = members.filter((item) => !expectedSet.has(item));
    const heldMembers = stored.filter((item) => item.status === 'held').map((item) => item.case_id);
    const violatedMembers = stored.filter((item) => item.status === 'violated').map((item) => item.case_id);
    return {
      rule_id: rule.id,
      evidence_level: rule.evidence_level,
      relation: rule.relation,
      observations: stored,
      held: { numerator: heldMembers.length, denominator: stored.length, members: heldMembers },
      violated: { numerator: violatedMembers.length, denominator: stored.length, members: violatedMembers },
      observation_members: members,
      expected_observation_members: expectedMembers,
      coverage: {
        complete: missingMembers.length === 0 && unexpectedMembers.length === 0 && expectedMembers.length > 0,
        missing_members: missingMembers,
        unexpected_members: unexpectedMembers,
      },
    };
  });
}

function buildSnapshotClassification(contract, evaluation, cases) {
  if (!isPlainObject(evaluation.snapshot_classification)) {
    throw new TypeError('evaluation.snapshot_classification must be an object');
  }
  const registry = deriveSnapshotClassificationRegistry(contract);
  const expectedMembers = registry.map((item) => item.snapshot_id);
  const caseMembers = namedCoverage(
    requireNonEmptyArray(cases.snapshot_classification, 'cases.snapshot_classification'),
    'snapshot_id',
    'snapshot classification cases',
  ).members;
  if (canonicalJson(caseMembers) !== canonicalJson(expectedMembers)) {
    throw new TypeError('snapshot classification must exactly match the normative domain');
  }
  const reconciled = reconcileSnapshotClassification(contract, evaluation.snapshot_classification);
  const snapshot = {
    evidence_level: 'implementation-snapshot',
    observations: cloneCanonical(reconciled.observations),
    held: cloneCanonical(reconciled.held),
    violated: cloneCanonical(reconciled.violated),
    observation_members: expectedMembers,
    expected_observation_members: expectedMembers,
    coverage: {
      complete: true,
      missing_members: [],
      unexpected_members: [],
    },
  };
  return snapshot;
}

function expectedValidationCases(cases) {
  const expected = requireNonEmptyArray(cases.pairs, 'cases.pairs')
    .filter((pair) => pair.relation_id === 'G8' || pair.pair_id === 'G7:blank-override-reason')
    .map((pair) => {
      if (pair.relation_id === 'G8') {
        const [, requiredGate, validationClass] = pair.pair_id.split(':');
        return {
          rule_id: pair.relation_id,
          case_id: pair.pair_id,
          validation_class: requireString(validationClass, `${pair.pair_id} validation class`),
          required_gate: requireString(requiredGate, `${pair.pair_id} required gate`),
        };
      }
      return {
        rule_id: pair.relation_id,
        case_id: pair.pair_id,
        validation_class: 'blank-override-reason',
        required_gate: null,
      };
    })
    .sort((left, right) => compareUtf8(left.rule_id, right.rule_id) || compareUtf8(left.case_id, right.case_id));
  namedCoverage(expected, 'case_id', 'declared invalid cases');
  if (expected.length === 0) throw new TypeError('declared invalid case domain must not be empty');
  return expected;
}

function validationResponseMember(errorCode) {
  return errorCode === null ? '<none>' : errorCode;
}

function buildValidation(evaluation, cases, relations, adapterErrors) {
  const observations = requireArray(evaluation.validation_observations, 'validation observations')
    .map((item, index) => {
      if (!isPlainObject(item)) throw new TypeError(`validation observations[${index}] must be an object`);
      requireString(item.rule_id, `validation observations[${index}].rule_id`);
      requireString(item.case_id, `validation observations[${index}].case_id`);
      requireString(item.validation_class, `validation observations[${index}].validation_class`);
      if (item.error_code !== null) requireString(item.error_code, `validation observations[${index}].error_code`);
      return cloneCanonical(item);
    })
    .sort((left, right) => compareUtf8(left.rule_id, right.rule_id)
      || compareUtf8(left.case_id, right.case_id)
      || compareUtf8(left.validation_class, right.validation_class));
  const classes = [...new Set(observations.map((item) => item.validation_class))].sort(compareUtf8).map((validationClass) => {
    const stored = observations.filter((item) => item.validation_class === validationClass);
    const responses = [...new Set(stored.map((item) => validationResponseMember(item.error_code)))].sort(compareUtf8);
    return {
      validation_class: validationClass,
      observations: stored,
      exercised: {
        denominator: stored.length,
        members: stored.map((item) => item.case_id),
      },
      responses: { denominator: responses.length, members: responses },
    };
  });
  const expected = expectedValidationCases(cases);
  const expectedIds = new Set(expected.map((item) => item.case_id));
  const failures = [];
  const passedMembers = [];
  for (const declared of expected) {
    const matching = observations.filter((item) => item.case_id === declared.case_id);
    const reasons = [];
    if (matching.length === 0) reasons.push('MISSING_VALIDATION_RESPONSE');
    if (matching.length > 1) reasons.push('DUPLICATE_VALIDATION_RESPONSE');
    if (matching.some((item) => item.rule_id !== declared.rule_id)) reasons.push('VALIDATION_RULE_MISMATCH');
    if (matching.some((item) => item.validation_class !== declared.validation_class)) reasons.push('VALIDATION_CLASS_MISMATCH');
    if (declared.required_gate !== null
      && matching.some((item) => item.required_gate !== declared.required_gate)) reasons.push('REQUIRED_GATE_MISMATCH');
    if (matching.some((item) => item.error_code !== 'INVALID_INPUT')) reasons.push('INVALID_INPUT_NOT_OBSERVED');
    const relation = relations.find((item) => item.rule_id === declared.rule_id);
    const relationObservation = relation?.observations.find((item) => item.case_id === declared.case_id);
    if (relationObservation?.status !== 'held') reasons.push('INVALID_RELATION_NOT_HELD');
    if (adapterErrors.length > 0) reasons.push('ADAPTER_ERRORS_PRESENT');
    if (reasons.length > 0) failures.push({ ...declared, reasons });
    else passedMembers.push(declared.case_id);
  }
  const unexpectedCaseIds = [...new Set(observations
    .filter((item) => !expectedIds.has(item.case_id))
    .map((item) => item.case_id))].sort(compareUtf8);
  for (const caseId of unexpectedCaseIds) {
    const observed = observations.find((item) => item.case_id === caseId);
    failures.push({ rule_id: observed.rule_id, case_id: caseId, reasons: ['UNEXPECTED_VALIDATION_RESPONSE'] });
  }
  failures.sort((left, right) => compareUtf8(left.rule_id, right.rule_id) || compareUtf8(left.case_id, right.case_id));
  return {
    observations,
    exercised: {
      denominator: observations.length,
      members: observations.map((item) => item.case_id),
    },
    classes,
    reconciliation: {
      complete: failures.length === 0,
      expected: { denominator: expected.length, members: expected.map((item) => item.case_id) },
      passed: { numerator: passedMembers.length, denominator: expected.length, members: passedMembers },
      failures,
    },
  };
}

function collectMutationErrorCodes(value, seen = new Set(), codes = []) {
  if (value === null || typeof value !== 'object') return codes;
  if (seen.has(value)) return codes;
  seen.add(value);
  if (!Array.isArray(value) && Object.hasOwn(value, 'error_code') && value.error_code !== null) {
    codes.push(String(value.error_code));
  }
  for (const item of Object.values(value)) collectMutationErrorCodes(item, seen, codes);
  return [...new Set(codes)].sort(compareUtf8);
}

function classifyMutationViolation(item, mutationId, expectedWitnesses, declaredDomain) {
  const errorCodes = collectMutationErrorCodes(item);
  const reasons = [];
  const validShape = isPlainObject(item)
    && typeof item.rule_id === 'string'
    && item.rule_id.trim().length > 0
    && typeof item.case_id === 'string'
    && item.case_id.trim().length > 0
    && item.mutation_id === mutationId
    && typeof item.detail === 'string'
    && item.detail.trim().length > 0
    && Number.isInteger(item.changed_field_count)
    && item.changed_field_count >= 0
    && ['named', 'generated'].includes(item.fixture_class)
    && ['boundary', 'interior'].includes(item.value_class)
    && typeof item.role_id === 'string'
    && item.role_id.trim().length > 0
    && item.declared_domain === declaredDomain;
  if (!validShape) reasons.push('MALFORMED_MUTATION_EVIDENCE');
  if (errorCodes.length > 0) reasons.push('ERROR_CODED_MUTATION_EVIDENCE');
  if (isPlainObject(item) && typeof item.case_id === 'string' && item.case_id.includes(':coverage')) {
    reasons.push('COVERAGE_MUTATION_EVIDENCE');
  } else if (validShape) {
    const expected = expectedWitnesses.get(`${item.rule_id}:${item.case_id}`);
    if (!expected) {
      reasons.push('NON_WITNESS_MUTATION_EVIDENCE');
    } else {
      if (item.changed_field_count !== expected.changed_field_count) reasons.push('CHANGED_FIELD_COUNT_MISMATCH');
      if (item.fixture_class !== expected.fixture_class) reasons.push('FIXTURE_CLASS_MISMATCH');
      if (item.value_class !== expected.value_class) reasons.push('VALUE_CLASS_MISMATCH');
      if (item.role_id !== expected.role_id) reasons.push('ROLE_ID_MISMATCH');
    }
  }
  return { semantic: reasons.length === 0, errorCodes, reasons };
}

function buildMutations(mutationResults, witnessDomain, contract) {
  const declaredMutations = new Map(contract.mutation_registry.map((item) => [item.id, [...item.targeted_rules]]));
  const results = requireNonEmptyArray(mutationResults, 'mutation_results')
    .map((item) => cloneCanonical(item))
    .sort((left, right) => compareUtf8(left.mutation_id, right.mutation_id));
  namedCoverage(results, 'mutation_id', 'mutation_results');
  const expectedWitnesses = new Map(witnessDomain.records.map((item) => [
    `${item.rule_id}:${item.case_id}`,
    item,
  ]));
  const mutationEvidenceErrors = [];
  const reviewedViolationMembers = [];
  const semanticViolationMembers = [];
  for (const result of results) {
    const targetedRules = declaredMutations.get(result.mutation_id);
    if (!targetedRules) throw new TypeError(`unknown declared mutation: ${result.mutation_id}`);
    if (canonicalJson(result.targeted_rules) !== canonicalJson(targetedRules)) {
      throw new TypeError(`mutation targeted rules contradict declaration: ${result.mutation_id}`);
    }
    const violations = requireArray(result.violations, `${result.mutation_id}.violations`);
    const semanticViolations = [];
    violations.forEach((item, violationIndex) => {
      const violationMember = `${result.mutation_id}:${violationIndex}`;
      reviewedViolationMembers.push(violationMember);
      const classification = classifyMutationViolation(
        item,
        result.mutation_id,
        expectedWitnesses,
        contract.fixture_domain,
      );
      if (classification.semantic) {
        semanticViolations.push(item);
        semanticViolationMembers.push(violationMember);
      } else {
        mutationEvidenceErrors.push({
          mutation_id: result.mutation_id,
          violation_index: violationIndex,
          rule_id: isPlainObject(item) && typeof item.rule_id === 'string' ? item.rule_id : null,
          case_id: isPlainObject(item) && typeof item.case_id === 'string' ? item.case_id : null,
          error_codes: classification.errorCodes,
          reasons: classification.reasons,
        });
      }
    });
    const targetedViolations = semanticViolations.filter((item) => targetedRules.includes(item.rule_id));
    const derivedState = targetedViolations.length > 0 ? 'killed' : 'survived';
    if (result.state !== derivedState) {
      throw new TypeError(`mutation state contradicts valid targeted witnesses: ${result.mutation_id}`);
    }
    const derivedCounterexample = selectCanonicalCounterexample(targetedViolations);
    if (canonicalJson(result.counterexample) !== canonicalJson(derivedCounterexample)) {
      throw new TypeError(`mutation counterexample contradicts canonical witness: ${result.mutation_id}`);
    }
  }
  const declaredMembers = [...declaredMutations.keys()].sort(compareUtf8);
  const resultMembers = results.map((item) => item.mutation_id);
  const resultSet = new Set(resultMembers);
  const missingMembers = declaredMembers.filter((item) => !resultSet.has(item));
  const members = results.filter((item) => item.state === 'killed').map((item) => item.mutation_id);
  const survivors = results.filter((item) => item.state === 'survived').map((item) => item.mutation_id);
  return {
    results,
    result_coverage: { denominator: resultMembers.length, members: resultMembers },
    declared_coverage: {
      denominator: declaredMembers.length,
      members: declaredMembers,
      missing_members: missingMembers,
      complete: missingMembers.length === 0,
    },
    summary: { numerator: members.length, denominator: declaredMembers.length, members, survivors },
    mutation_violation_review: {
      denominator: reviewedViolationMembers.length,
      members: reviewedViolationMembers,
    },
    semantic_mutation_violations: {
      denominator: semanticViolationMembers.length,
      members: semanticViolationMembers,
    },
    mutation_evidence_errors: mutationEvidenceErrors,
  };
}

function normalizeGit(git) {
  if (!isPlainObject(git)) throw new TypeError('git metadata must be an object');
  if (git.available === false) {
    const fabricatedCommit = git.commit !== undefined && git.commit !== null;
    const fabricatedPaths = git.changed_paths !== undefined
      && (!Array.isArray(git.changed_paths) || git.changed_paths.length > 0);
    const fabricatedState = git.tracked_worktree_state !== undefined && git.tracked_worktree_state !== 'unavailable';
    if (fabricatedCommit || fabricatedPaths || fabricatedState) throw new TypeError('incoherent Git metadata: unavailable Git carries repository state');
    return {
      available: false,
      commit: null,
      tracked_worktree_state: 'unavailable',
      changed_paths: [],
      reason: requireString(git.reason, 'git unavailable reason'),
    };
  }
  if (git.available !== true) throw new TypeError('git.available must be boolean');
  if (!GIT_COMMIT_PATTERN.test(git.commit)) throw new TypeError('incoherent Git metadata: commit must be a hexadecimal object id');
  if (!['clean', 'dirty'].includes(git.tracked_worktree_state)) {
    throw new TypeError('incoherent Git metadata: tracked_worktree_state must be clean or dirty');
  }
  const changedPaths = requireArray(git.changed_paths, 'git.changed_paths')
    .map((item) => canonicalRepositoryPath(item, 'git changed path'))
    .sort(compareUtf8);
  if (new Set(changedPaths).size !== changedPaths.length) throw new TypeError('incoherent Git metadata: changed paths must be unique');
  if (git.tracked_worktree_state === 'clean' && changedPaths.length !== 0) {
    throw new TypeError('incoherent Git metadata: clean state has changed paths');
  }
  if (git.tracked_worktree_state === 'dirty' && changedPaths.length === 0) {
    throw new TypeError('incoherent Git metadata: dirty state has no changed paths');
  }
  return {
    available: true,
    commit: requireString(git.commit, 'git.commit'),
    tracked_worktree_state: requireString(git.tracked_worktree_state, 'git.tracked_worktree_state'),
    changed_paths: changedPaths,
  };
}

function buildCaseDefinition(contract, cases, recordedWitnessDomain = null) {
  if (!isPlainObject(cases) || !isPlainObject(cases.definition)) {
    throw new TypeError('cases must contain a definition object');
  }
  const base = requireNonEmptyArray(cases.base, 'cases.base');
  const pairs = requireNonEmptyArray(cases.pairs, 'cases.pairs');
  const snapshotCases = requireNonEmptyArray(cases.snapshot_classification, 'cases.snapshot_classification');
  const baseCoverage = namedCoverage(base, 'role_id', 'cases.base');
  const pairCoverage = namedCoverage(pairs, 'pair_id', 'cases.pairs');
  const snapshotCoverage = namedCoverage(snapshotCases, 'snapshot_id', 'cases.snapshot_classification');
  const snapshotRegistry = deriveSnapshotClassificationRegistry(contract);
  const expectedSnapshotMembers = snapshotRegistry.map((item) => item.snapshot_id);
  if (canonicalJson(snapshotCoverage.members) !== canonicalJson(expectedSnapshotMembers)) {
    throw new TypeError('snapshot classification must exactly match the normative domain');
  }
  const witnessDomain = recordedWitnessDomain === null
    ? buildMutationWitnessDomain(cases)
    : normalizeMutationWitnessDomain(recordedWitnessDomain);
  const pairedWitnesses = witnessDomain.records.filter((item) => /^G[1-8]$/.test(item.rule_id));
  const baseWitnesses = witnessDomain.records.filter((item) => item.rule_id === 'G9');
  const replayWitnesses = witnessDomain.records.filter((item) => item.rule_id === 'G10');
  if (canonicalJson(pairedWitnesses.map((item) => item.case_id)) !== canonicalJson(pairCoverage.members)
    || canonicalJson(baseWitnesses.map((item) => item.role_id)) !== canonicalJson(baseCoverage.members)
    || replayWitnesses.length !== 1
    || replayWitnesses[0].case_id !== 'G10:identical-domain-replay') {
    throw new TypeError('mutation witness domain contradicts recorded base or pair cases');
  }
  const definition = cloneCanonical(cases.definition);
  const suppliedFingerprint = requireString(definition.fingerprint, 'cases.definition.fingerprint');
  delete definition.fingerprint;
  const suppliedClassificationFingerprint = requireString(
    definition.counterexample_classification_fingerprint,
    'cases.definition.counterexample_classification_fingerprint',
  );
  if (suppliedClassificationFingerprint !== counterexampleClassificationFingerprint(witnessDomain)) {
    throw new TypeError('counterexample classification fingerprint mismatch');
  }
  const expectedSnapshotCases = snapshotRegistry.map((item) => ({
    snapshot_id: item.snapshot_id,
    snapshot_field: item.snapshot_field,
    position: item.position,
    target_composite: item.expected_composite,
    expected_machine_recommendation: item.expected_machine_recommendation,
    role_id: item.role_id,
    liveness_factor: item.liveness_factor,
    timeline_factor: item.timeline_factor,
  }));
  if (canonicalJson(definition.snapshot_classification_order) !== canonicalJson(expectedSnapshotMembers)
    || canonicalJson(definition.snapshot_classification_cases) !== canonicalJson(expectedSnapshotCases)) {
    throw new TypeError('snapshot classification definition contradicts the normative domain');
  }
  const computedFingerprint = sha256(definition);
  if (suppliedFingerprint !== computedFingerprint) throw new TypeError('case-definition fingerprint mismatch');
  return {
    definition: { ...definition, fingerprint: computedFingerprint },
    base_domain: baseCoverage,
    relation_domain: pairCoverage,
    snapshot_domain: snapshotCoverage,
    mutation_witness_domain: witnessDomain,
  };
}

function deriveOutcome({
  exitCode,
  stopCondition,
  relations,
  snapshotClassification,
  validation,
  mutations,
  violations,
  adapterErrors,
}) {
  const incompleteRelations = relations.filter((relation) => !relation.coverage.complete).map((relation) => relation.rule_id);
  const failureReasons = [];
  if (exitCode !== 0) failureReasons.push('NONZERO_EXIT');
  if (stopCondition !== CLEAN_STOP_CONDITION) failureReasons.push('STOP_CONDITION_MISMATCH');
  if (violations.length > 0) failureReasons.push('PRODUCTION_VIOLATIONS');
  if (adapterErrors.length > 0) failureReasons.push('ADAPTER_ERRORS');
  if (incompleteRelations.length > 0) failureReasons.push('INCOMPLETE_RELATION_COVERAGE');
  if (!snapshotClassification.coverage.complete) failureReasons.push('INCOMPLETE_SNAPSHOT_CLASSIFICATION_COVERAGE');
  if (snapshotClassification.violated.numerator > 0) failureReasons.push('SNAPSHOT_CLASSIFICATION_VIOLATIONS');
  if (!validation.reconciliation.complete) failureReasons.push('INVALID_EVIDENCE_RECONCILIATION');
  if (!mutations.declared_coverage.complete) failureReasons.push('INCOMPLETE_MUTATION_COVERAGE');
  if (mutations.summary.survivors.length > 0) failureReasons.push('MUTATION_SURVIVORS');
  if (mutations.mutation_evidence_errors.length > 0) failureReasons.push('MUTATION_EVIDENCE_ERRORS');
  return {
    status: failureReasons.length === 0 ? 'clean' : 'failed',
    failure_reasons: failureReasons,
    relation_coverage: {
      numerator: relations.length - incompleteRelations.length,
      denominator: relations.length,
      members: relations.filter((relation) => relation.coverage.complete).map((relation) => relation.rule_id),
      missing_members: incompleteRelations,
    },
    mutation_coverage: cloneCanonical(mutations.declared_coverage),
  };
}

/** Build a deterministic machine evidence envelope from stored run observations. */
export function buildEvidence(context) {
  if (!isPlainObject(context)) throw new TypeError('context must be an object');
  const warnings = requireArray(context.warnings, 'warnings').map((item) => requireString(item, 'warning'));
  const extraUntestedAreas = requireArray(context.untested_areas, 'untested_areas')
    .map((item) => requireString(item, 'untested area'));
  Object.entries(context).forEach(([key, value], index) => {
    if (key === 'warnings' || key === 'untested_areas') return;
    validateEvidenceText(key, `context key[${index}]`);
    validateJsonEvidenceText(value, `context.${key}`);
  });
  const contract = validateContract(context.contract);
  if (!isPlainObject(context.source_sets)) throw new TypeError('source_sets must be an object');
  if (!isPlainObject(context.evaluation)) throw new TypeError('evaluation must be an object');
  if (!isPlainObject(context.environment)) throw new TypeError('environment must be an object');
  const productionSources = sourceSet(context.source_sets.production, 'production');
  const verifierSources = sourceSet(context.source_sets.verifier, 'verifier');
  const caseDefinition = buildCaseDefinition(contract, context.cases);
  const fingerprints = {
    contract: sha256(contract),
    production_source_set: productionSources.fingerprint,
    verifier_source_set: verifierSources.fingerprint,
    implementation_snapshot: sha256(contract.implementation_snapshot),
    fixture_domain: sha256(contract.fixture_domain),
    generated_case_definition: caseDefinition.definition.fingerprint,
    mutation_witness_domain: caseDefinition.mutation_witness_domain.fingerprint,
  };
  const timestamp = requireString(context.timestamp, 'timestamp');
  const runId = `${timestampSlug(timestamp)}-${fingerprints.contract.slice(0, 8)}-${fingerprints.production_source_set.slice(0, 8)}-${fingerprints.generated_case_definition.slice(0, 8)}`;
  const relations = buildRelations(contract, context.evaluation, context.cases);
  const snapshotClassification = buildSnapshotClassification(contract, context.evaluation, context.cases);
  const adapterErrors = requireArray(context.evaluation.adapter_errors, 'evaluation.adapter_errors')
    .map((item, index) => {
      if (!isPlainObject(item)) throw new TypeError(`evaluation.adapter_errors[${index}] must be an object`);
      requireString(item.rule_id, `evaluation.adapter_errors[${index}].rule_id`);
      requireString(item.case_id, `evaluation.adapter_errors[${index}].case_id`);
      requireString(item.error_code, `evaluation.adapter_errors[${index}].error_code`);
      return cloneCanonical(item);
    }).sort(compareRecords);
  const validation = buildValidation(context.evaluation, context.cases, relations, adapterErrors);
  const mutations = buildMutations(context.mutation_results, caseDefinition.mutation_witness_domain, contract);
  const counterexamples = mutations.results
    .filter((result) => result.counterexample !== null && result.counterexample !== undefined)
    .map((result) => cloneCanonical(result.counterexample))
    .sort(compareRecords);
  const untestedAreas = [...MANDATORY_UNTESTED_AREAS, ...extraUntestedAreas]
    .filter((item, index, items) => items.indexOf(item) === index);
  const violations = requireArray(context.evaluation.violations, 'evaluation.violations')
    .map((item, index) => {
      if (!isPlainObject(item)) throw new TypeError(`evaluation.violations[${index}] must be an object`);
      requireString(item.rule_id, `evaluation.violations[${index}].rule_id`);
      requireString(item.case_id, `evaluation.violations[${index}].case_id`);
      requireString(item.detail, `evaluation.violations[${index}].detail`);
      return cloneCanonical(item);
    }).sort(compareRecords);
  const violationSummary = coverage(violations, recordMember, 'violations');
  const adapterErrorSummary = coverage(adapterErrors, recordMember, 'adapter errors');
  const observedViolationMembers = relations
    .flatMap((relation) => relation.observations
      .filter((item) => item.status === 'violated')
      .map((item) => recordMember(item)))
    .sort(compareUtf8);
  if (canonicalJson(observedViolationMembers) !== canonicalJson([...violationSummary.members].sort(compareUtf8))) {
    throw new TypeError('violation members contradict relation observations');
  }
  const traceRelation = relations.find((relation) => relation.rule_id === 'G9');
  if (!Number.isInteger(context.exit_code) || context.exit_code < 0) throw new TypeError('exit_code must be a nonnegative integer');
  const stopCondition = requireString(context.stop_condition, 'stop_condition');
  const outcome = deriveOutcome({
    exitCode: context.exit_code,
    stopCondition,
    relations,
    snapshotClassification,
    validation,
    mutations,
    violations,
    adapterErrors,
  });
  const envelope = {
    schema_version: 'gateproof-evidence.v1',
    run_id: runId,
    command_mode: requireString(context.mode, 'mode'),
    timestamp,
    contract: cloneCanonical(contract),
    fingerprints,
    source_sets: { production: productionSources, verifier: verifierSources },
    case_definition: caseDefinition,
    adapter_id: requireString(context.evaluation.adapter_id, 'evaluation.adapter_id'),
    relations,
    snapshot_classification: snapshotClassification,
    validation,
    violations,
    violation_summary: violationSummary,
    adapter_errors: adapterErrors,
    adapter_error_summary: adapterErrorSummary,
    mutations,
    counterexamples,
    trace_reconciliation: {
      tolerance: requireFiniteNumber(context.trace_tolerance, 'trace_tolerance'),
      held: traceRelation?.held ?? { numerator: 0, denominator: 0, members: [] },
      violated: traceRelation?.violated ?? { numerator: 0, denominator: 0, members: [] },
      observation_members: traceRelation?.observation_members ?? [],
    },
    environment: {
      node_version: requireString(context.environment.node_version, 'environment.node_version'),
      platform: requireString(context.environment.platform, 'environment.platform'),
      arch: requireString(context.environment.arch, 'environment.arch'),
    },
    git: normalizeGit(context.git),
    options: cloneCanonical(context.options),
    warnings,
    stop_condition: stopCondition,
    exit_code: context.exit_code,
    outcome,
    untested_areas: untestedAreas,
    human_attestation: { status: 'not-recorded', owner: 'named-human' },
    conclusion: outcome.status === 'clean' ? BOUNDED_CONCLUSION : null,
  };
  validateJsonEvidenceText(envelope, 'envelope');
  validateEvidenceEnvelopeSchema(envelope);
  return envelope;
}

function markdownCell(value) {
  return markdownText(value);
}

function markdownText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\`*[\]{}#|~])/g, '\\$1')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_');
}

function markdownCode(value) {
  const source = String(value);
  const longestRun = Math.max(0, ...(source.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const needsPadding = source.startsWith('`') || source.endsWith('`')
    || (source.startsWith(' ') && source.endsWith(' '));
  return `${fence}${needsPadding ? ' ' : ''}${source}${needsPadding ? ' ' : ''}${fence}`;
}

function members(values) {
  return values.length ? values.join(', ') : '(none)';
}

function markdownMembers(values) {
  return markdownText(members(values));
}

function sourceManifestSection(title, sourceSetRecord) {
  return [
    `### ${title}`,
    '',
    `Files recorded: ${sourceSetRecord.coverage.denominator} (${markdownMembers(sourceSetRecord.coverage.members)})`,
    '',
    '| Path | SHA-256 |',
    '|---|---|',
    ...sourceSetRecord.manifest.map((entry) => `| ${markdownCell(entry.path)} | ${markdownCode(entry.sha256)} |`),
    '',
  ];
}

/** Render the machine envelope as a bounded, reviewer-readable assurance case. */
export function renderAssuranceCase(envelope) {
  if (!isPlainObject(envelope)) throw new TypeError('envelope must be an object');
  verifyEnvelopeIntegrity(envelope);
  const snapshot = envelope.contract.implementation_snapshot;
  const claimSection = envelope.outcome.status === 'clean' ? [
    '## Claim, evidence, and limit',
    '',
    '| Claim | Evidence | Explicit limit |',
    '|---|---|---|',
    '| Supplied hard gates controlled decisions | G1, G2, G3 observations | Does not establish that supplied gate values were true |',
    '| Invalid evidence did not become a recommendation | G8 cases | Tests only declared invalid classes |',
    '| Recorded classifier matched the implementation snapshot | Named below/at/above snapshot observations | Snapshot values remain unsettled and are not endorsed as correct policy |',
    '| Arithmetic and trace labels survived computation | G6 and G9 | Does not authenticate the named records |',
    '| The verifier detected targeted regressions | Named mutation outcomes and counterexamples | Does not prove detection of every possible bug |',
    '| The run can be replayed | Contract, source, fixture, and environment fingerprints | Other environments may expose untested behavior |',
    '',
  ] : [
    '## Failure status',
    '',
    'No affirmative assurance claim is emitted for this run.',
    '',
    `Failure reasons: ${markdownMembers(envelope.outcome.failure_reasons)}`,
    '',
  ];
  const lines = [
    '# GateProof assurance case',
    '',
    '## Recorded run',
    '',
    `- Run ID: ${markdownCode(envelope.run_id)}`,
    `- Timestamp: ${markdownCode(envelope.timestamp)}`,
    `- Command mode: ${markdownCode(envelope.command_mode)}`,
    `- Stop condition: ${markdownCode(envelope.stop_condition)} (exit ${envelope.exit_code})`,
    `- Run outcome: ${markdownCode(envelope.outcome.status)}`,
    `- Contract: ${markdownCode(envelope.contract.contract_id)} v${markdownCode(envelope.contract.contract_version)}`,
    `- Fixture domain: ${markdownCode(envelope.contract.fixture_domain)}`,
    '',
    'This report records finite observations against the declared GateProof contract. Supplied evidence truth and human judgment remain outside this run.',
    '',
    '## Implementation snapshot',
    '',
    `- Snapshot contract version: ${markdownCode(snapshot.contract_version)}`,
    `- Weights: ${Object.entries(snapshot.weights).map(([name, value]) => `${markdownText(name)}=${markdownCode(value)}`).join(', ')}`,
    `- Apply threshold: ${markdownCode(snapshot.apply_threshold)}`,
    `- Consider floor: ${markdownCode(snapshot.consider_floor)}`,
    `- Gate zero: ${markdownCode(snapshot.gate_zero)}`,
    `- Soft-timeline threshold: ${markdownCode(snapshot.soft_timeline_threshold)}`,
    `- Unsettled fields: ${markdownMembers(snapshot.unsettled)}`,
    '',
    '## Recorded case definition',
    '',
    `- Definition fingerprint: ${markdownCode(envelope.case_definition.definition.fingerprint)}`,
    `- Base roles recorded: ${envelope.case_definition.base_domain.denominator} (${markdownMembers(envelope.case_definition.base_domain.members)})`,
    `- Relation pairs recorded: ${envelope.case_definition.relation_domain.denominator} (${markdownMembers(envelope.case_definition.relation_domain.members)})`,
    `- Snapshot-classification cases recorded: ${envelope.case_definition.snapshot_domain.denominator} (${markdownMembers(envelope.case_definition.snapshot_domain.members)})`,
    `- Mutation ranking witnesses recorded: ${envelope.case_definition.mutation_witness_domain.denominator}`,
    `- Mutation ranking witness fingerprint: ${markdownCode(envelope.case_definition.mutation_witness_domain.fingerprint)}`,
    '',
    ...claimSection,
    '## Relation observations',
    '',
    '| Relation | Evidence level | Held | Violated | Coverage | Named observation members |',
    '|---|---|---:|---:|---|---|',
    ...envelope.relations.map((relation) => (
      `| ${markdownCell(relation.rule_id)} — ${markdownCell(relation.relation)} | ${markdownCell(relation.evidence_level)} | ${relation.held.numerator}/${relation.held.denominator} | ${relation.violated.numerator}/${relation.violated.denominator} | ${relation.coverage.complete ? 'complete' : 'incomplete'} | ${markdownCell(members(relation.observation_members))} |`
    )),
    '',
    '## Implementation-snapshot classification',
    '',
    `Snapshot observations held: ${envelope.snapshot_classification.held.numerator}/${envelope.snapshot_classification.held.denominator} held (${markdownMembers(envelope.snapshot_classification.held.members)})`,
    `Snapshot coverage: ${envelope.snapshot_classification.coverage.complete ? 'complete' : 'incomplete'}`,
    'These observations verify conformance to the unsettled snapshot; they do not establish that its thresholds are correct in the world.',
    '',
    '| Snapshot member | Field | Position | Expected composite | Observed composite | Expected recommendation | Observed recommendation | Status |',
    '|---|---|---|---:|---:|---|---|---|',
    ...envelope.snapshot_classification.observations.map((item) => (
      `| ${markdownCell(item.snapshot_id)} | ${markdownCell(item.snapshot_field)} | ${markdownCell(item.position)} | ${markdownCell(item.expected_composite)} | ${markdownCell(item.observed_composite)} | ${markdownCell(item.expected_machine_recommendation)} | ${markdownCell(item.observed_machine_recommendation)} | ${markdownCell(item.status)} |`
    )),
    '',
    '## Validation observations',
    '',
    `Validation cases exercised: ${envelope.validation.exercised.denominator} (${markdownMembers(envelope.validation.exercised.members)})`,
    `Declared invalid cases passed: ${envelope.validation.reconciliation.passed.numerator}/${envelope.validation.reconciliation.passed.denominator} (${markdownMembers(envelope.validation.reconciliation.passed.members)})`,
    `Validation reconciliation: ${envelope.validation.reconciliation.complete ? 'complete' : 'failed'}`,
    '',
    '| Class | Observations | Named case members | Observed responses |',
    '|---|---:|---|---|',
    ...envelope.validation.classes.map((item) => (
      `| ${markdownCell(item.validation_class)} | ${item.exercised.denominator} | ${markdownCell(members(item.exercised.members))} | ${markdownCell(members(item.responses.members))} |`
    )),
    '',
    '### Validation reconciliation failures',
    '',
    '| Rule | Case | Reasons |',
    '|---|---|---|',
    ...(envelope.validation.reconciliation.failures.length
      ? envelope.validation.reconciliation.failures.map((item) => (
        `| ${markdownCell(item.rule_id)} | ${markdownCell(item.case_id)} | ${markdownCell(members(item.reasons))} |`
      ))
      : ['| — | — | None recorded |']),
    '',
    '## Trace reconciliation',
    '',
    `- Trace observations held: ${envelope.trace_reconciliation.held.numerator}/${envelope.trace_reconciliation.held.denominator} (${markdownMembers(envelope.trace_reconciliation.observation_members)})`,
    `- Trace reconciliation tolerance: ${markdownCode(envelope.trace_reconciliation.tolerance)}`,
    '',
    '## Production violations',
    '',
    `Violations recorded: ${envelope.violation_summary.denominator} (${markdownMembers(envelope.violation_summary.members)})`,
    '',
    '| Rule | Case | Detail |',
    '|---|---|---|',
    ...(envelope.violations.length ? envelope.violations.map((item) => (
      `| ${markdownCell(item.rule_id)} | ${markdownCell(item.case_id)} | ${markdownCell(item.detail)} |`
    )) : ['| — | — | None recorded |']),
    '',
    '## Adapter errors',
    '',
    `Adapter errors recorded: ${envelope.adapter_error_summary.denominator} (${markdownMembers(envelope.adapter_error_summary.members)})`,
    '',
    '| Rule | Case | Error code |',
    '|---|---|---|',
    ...(envelope.adapter_errors.length ? envelope.adapter_errors.map((item) => (
      `| ${markdownCell(item.rule_id)} | ${markdownCell(item.case_id)} | ${markdownCell(item.error_code)} |`
    )) : ['| — | — | None recorded |']),
    '',
    '## Mutation challenge',
    '',
    `${envelope.outcome.status === 'clean' ? 'Mutations caught' : 'Mutations killed'}: ${envelope.mutations.summary.numerator}/${envelope.mutations.summary.denominator} (${markdownMembers(envelope.mutations.summary.members)})`,
    '',
    `Survivors: ${markdownMembers(envelope.mutations.summary.survivors)}`,
    `Missing declared mutation results: ${markdownMembers(envelope.mutations.declared_coverage.missing_members)}`,
    '',
    '| Mutation | State | Targeted rules |',
    '|---|---|---|',
    ...envelope.mutations.results.map((result) => (
      `| ${markdownCell(result.mutation_id)} | ${markdownCell(result.state)} | ${markdownCell(members(result.targeted_rules))} |`
    )),
    '',
    '### Mutation evidence errors',
    '',
    `Mutation violation records reviewed: ${envelope.mutations.mutation_violation_review.denominator} (${markdownMembers(envelope.mutations.mutation_violation_review.members)})`,
    `Semantic mutation violations: ${envelope.mutations.semantic_mutation_violations.denominator} (${markdownMembers(envelope.mutations.semantic_mutation_violations.members)})`,
    `Mutation evidence errors: ${envelope.mutations.mutation_evidence_errors.length}`,
    '',
    '| Mutation | Violation index | Rule | Case | Error codes | Reasons |',
    '|---|---:|---|---|---|---|',
    ...(envelope.mutations.mutation_evidence_errors.length
      ? envelope.mutations.mutation_evidence_errors.map((item) => (
        `| ${markdownCell(item.mutation_id)} | ${item.violation_index} | ${markdownCell(item.rule_id ?? '—')} | ${markdownCell(item.case_id ?? '—')} | ${markdownCell(members(item.error_codes))} | ${markdownCell(members(item.reasons))} |`
      ))
      : ['| — | — | — | — | None recorded | None recorded |']),
    '',
    '## Canonical counterexamples',
    '',
    ...(envelope.counterexamples.length ? envelope.counterexamples.map((item) => (
      `- ${markdownCode(item.mutation_id)}: ${markdownCode(item.case_id)} (${markdownText(item.fixture_class)}, ${markdownText(item.value_class)}; declared domain ${markdownCode(item.declared_domain)})`
    )) : ['- None recorded.']),
    '',
    '## Verified-versus-inferred boundary',
    '',
    '| Output or claim | Classification | Basis |',
    '|---|---|---|',
    '| Contract rules | Human-approved policy input | Versioned contract |',
    '| Synthetic and transformed factors | Synthetic or script-generated input | Stored fixtures and deterministic generator |',
    '| Composite and machine recommendation | Script output | Production scorer observation |',
    '| Contract-relation outcome | Script output | Independent evaluator observation |',
    '| Mutation outcome and counterexample | Script output | Isolated mutation challenge |',
    '| Fingerprints and counts | Script output | Stored manifests and observation arrays |',
    '| Carried source labels | Fixture-supplied metadata | Presence and preservation checked; authenticity not checked |',
    '| Real posting liveness | Not tested here | Requires external ATS evidence |',
    '| Legal correctness of a real timeline | Not tested here | Requires authoritative records and qualified human interpretation |',
    '',
    '## Fingerprints',
    '',
    ...Object.entries(envelope.fingerprints).map(([name, fingerprint]) => `- ${markdownText(name)}: ${markdownCode(fingerprint)}`),
    '',
    ...sourceManifestSection('Production source manifest', envelope.source_sets.production),
    ...sourceManifestSection('Verifier source manifest', envelope.source_sets.verifier),
    '## Environment and Git',
    '',
    `- Node: ${markdownCode(envelope.environment.node_version)}`,
    `- Platform: ${markdownCode(envelope.environment.platform)} / ${markdownCode(envelope.environment.arch)}`,
  ];
  if (envelope.git.available) {
    lines.push(
      `- Git commit: ${markdownCode(envelope.git.commit)}`,
      `- Git tracked-worktree state: ${markdownCode(envelope.git.tracked_worktree_state)}`,
      `- Git changed paths: ${markdownMembers(envelope.git.changed_paths)}`,
    );
  } else {
    lines.push(`- Git: unavailable (${markdownText(envelope.git.reason)})`);
  }
  lines.push(
    '',
    '## Warnings',
    '',
    ...(envelope.warnings.length ? envelope.warnings.map((item) => `- ${markdownText(item)}`) : ['- None recorded.']),
    '',
    '## Untested areas',
    '',
    ...(envelope.untested_areas.length ? envelope.untested_areas.map((item) => `- ${markdownText(item)}`) : ['- None recorded.']),
    '',
    '## Human attestation',
    '',
    `Human attestation: ${markdownCode(envelope.human_attestation.status)} (owner: ${markdownCode(envelope.human_attestation.owner)}).`,
    '',
    ...(envelope.conclusion ? [
      '## Bounded conclusion',
      '',
      envelope.conclusion,
      '',
    ] : [
      '## Conclusion status',
      '',
      'No clean conclusion emitted for this failed run.',
      '',
    ]),
  );
  const markdown = lines.join('\n');
  validateRenderedAssuranceCase(envelope, markdown);
  return markdown;
}

function validateRenderedAssuranceCase(envelope, markdown) {
  const commonHeadings = [
    '# GateProof assurance case',
    '## Recorded run',
    '## Implementation snapshot',
    '## Recorded case definition',
  ];
  const tailHeadings = [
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
  const clean = envelope.outcome.status === 'clean';
  const expectedHeadings = [
    ...commonHeadings,
    clean ? '## Claim, evidence, and limit' : '## Failure status',
    ...tailHeadings,
    clean ? '## Bounded conclusion' : '## Conclusion status',
  ];
  const observedHeadings = markdown.split('\n').filter((line) => /^#{1,3} /.test(line));
  if (canonicalJson(observedHeadings) !== canonicalJson(expectedHeadings)) {
    throw harnessError('MARKDOWN_SECTION_STRUCTURE_MISMATCH');
  }
  if (FORBIDDEN_ASSURANCE_PATTERN.test(markdown)) {
    throw harnessError('FORBIDDEN_ASSURANCE_CLAIM');
  }
  const boundedConclusionCount = markdown.split(BOUNDED_CONCLUSION).length - 1;
  const expectedEnding = clean
    ? `## Bounded conclusion\n\n${BOUNDED_CONCLUSION}\n`
    : '## Conclusion status\n\nNo clean conclusion emitted for this failed run.\n';
  if (boundedConclusionCount !== (clean ? 1 : 0) || !markdown.endsWith(expectedEnding)) {
    throw harnessError('MARKDOWN_CONCLUSION_MISMATCH');
  }
  const agreementTokens = [envelope.run_id, ...Object.values(envelope.fingerprints)];
  if (agreementTokens.some((token) => !markdown.includes(String(token)))) {
    throw harnessError('MARKDOWN_ENVELOPE_AGREEMENT_MISMATCH');
  }
}

function harnessError(reason, cause = undefined) {
  const error = new Error(`GateProof evidence harness error: ${reason}`, cause ? { cause } : undefined);
  error.code = 'HARNESS_ERROR';
  error.reason = reason;
  return error;
}

function verifyEnvelopeIntegrity(envelope) {
  if (!isPlainObject(envelope)) throw harnessError('INVALID_ENVELOPE');
  try {
    validateEvidenceEnvelopeSchema(envelope);
  } catch (error) {
    throw harnessError('INVALID_ENVELOPE_SCHEMA', error);
  }
  try {
    validateJsonEvidenceText(envelope, 'envelope');
    requireArray(envelope.warnings, 'warnings').forEach((item) => requireString(item, 'warning'));
    requireArray(envelope.untested_areas, 'untested_areas')
      .forEach((item) => requireString(item, 'untested area'));
  } catch (error) {
    throw harnessError(error?.code === 'INVALID_EVIDENCE_TEXT'
      ? 'INVALID_EVIDENCE_TEXT'
      : 'INVALID_ENVELOPE_TEXT', error);
  }
  const contract = validateContract(envelope.contract);
  const rebuiltProductionSources = sourceSet(envelope.source_sets?.production?.manifest, 'production');
  const rebuiltVerifierSources = sourceSet(envelope.source_sets?.verifier?.manifest, 'verifier');
  if (canonicalJson(rebuiltProductionSources) !== canonicalJson(envelope.source_sets.production)
    || canonicalJson(rebuiltVerifierSources) !== canonicalJson(envelope.source_sets.verifier)) {
    throw harnessError('SOURCE_SET_COUNT_MISMATCH');
  }
  let rebuiltCaseDefinition;
  try {
    rebuiltCaseDefinition = buildCaseDefinition(contract, {
      definition: envelope.case_definition?.definition,
      base: envelope.case_definition?.base_domain?.members?.map((roleId) => ({ role_id: roleId })),
      pairs: envelope.case_definition?.relation_domain?.members?.map((pairId) => ({ pair_id: pairId })),
      snapshot_classification: envelope.case_definition?.snapshot_domain?.members
        ?.map((snapshotId) => ({ snapshot_id: snapshotId })),
    }, envelope.case_definition?.mutation_witness_domain);
  } catch (error) {
    if (/snapshot classification|implementation snapshot/.test(error?.message ?? '')) {
      throw harnessError('SNAPSHOT_CLASSIFICATION_DOMAIN_MISMATCH', error);
    }
    throw error;
  }
  if (canonicalJson(rebuiltCaseDefinition) !== canonicalJson(envelope.case_definition)) {
    throw harnessError('CASE_DOMAIN_COUNT_MISMATCH');
  }
  const expected = {
    contract: sha256(contract),
    production_source_set: rebuiltProductionSources.fingerprint,
    verifier_source_set: rebuiltVerifierSources.fingerprint,
    implementation_snapshot: sha256(contract.implementation_snapshot),
    fixture_domain: sha256(contract.fixture_domain),
    generated_case_definition: rebuiltCaseDefinition.definition.fingerprint,
    mutation_witness_domain: rebuiltCaseDefinition.mutation_witness_domain.fingerprint,
  };
  if (canonicalJson(expected) !== canonicalJson(envelope.fingerprints)) {
    throw harnessError('FINGERPRINT_MISMATCH');
  }
  const expectedRunId = `${timestampSlug(envelope.timestamp)}-${expected.contract.slice(0, 8)}-${expected.production_source_set.slice(0, 8)}-${expected.generated_case_definition.slice(0, 8)}`;
  if (envelope.run_id !== expectedRunId) throw harnessError('RUN_ID_MISMATCH');
  const relationObservations = requireArray(envelope.relations, 'relations').flatMap((relation) => relation.observations);
  const reconstructedCases = {
    base: rebuiltCaseDefinition.base_domain.members.map((roleId) => ({ role_id: roleId })),
    pairs: rebuiltCaseDefinition.relation_domain.members.map((pairId) => ({
      pair_id: pairId,
      relation_id: pairId.split(':')[0],
    })),
    snapshot_classification: rebuiltCaseDefinition.snapshot_domain.members
      .map((snapshotId) => ({ snapshot_id: snapshotId })),
  };
  const rebuiltRelations = buildRelations(contract, { observations: relationObservations }, reconstructedCases);
  if (canonicalJson(rebuiltRelations) !== canonicalJson(envelope.relations)) {
    throw harnessError('RELATION_COUNT_MISMATCH');
  }
  let rebuiltSnapshotClassification;
  try {
    rebuiltSnapshotClassification = buildSnapshotClassification(contract, {
      snapshot_classification: {
        observations: envelope.snapshot_classification?.observations,
        held: envelope.snapshot_classification?.held,
        violated: envelope.snapshot_classification?.violated,
      },
    }, reconstructedCases);
  } catch (error) {
    throw harnessError('SNAPSHOT_CLASSIFICATION_DOMAIN_MISMATCH', error);
  }
  if (canonicalJson(rebuiltSnapshotClassification) !== canonicalJson(envelope.snapshot_classification)) {
    throw harnessError('SNAPSHOT_CLASSIFICATION_COUNT_MISMATCH');
  }
  const rebuiltValidation = buildValidation(
    { validation_observations: envelope.validation?.observations },
    reconstructedCases,
    rebuiltRelations,
    envelope.adapter_errors,
  );
  if (canonicalJson(rebuiltValidation) !== canonicalJson(envelope.validation)) {
    throw harnessError('VALIDATION_COUNT_MISMATCH');
  }
  const rebuiltMutations = buildMutations(
    envelope.mutations?.results,
    rebuiltCaseDefinition.mutation_witness_domain,
    contract,
  );
  if (canonicalJson(rebuiltMutations) !== canonicalJson(envelope.mutations)) {
    throw harnessError('MUTATION_COUNT_MISMATCH');
  }
  const rebuiltCounterexamples = rebuiltMutations.results
    .filter((result) => result.counterexample !== null && result.counterexample !== undefined)
    .map((result) => cloneCanonical(result.counterexample))
    .sort(compareRecords);
  if (canonicalJson(rebuiltCounterexamples) !== canonicalJson(envelope.counterexamples)) {
    throw harnessError('COUNTEREXAMPLE_MISMATCH');
  }
  const rebuiltViolationSummary = coverage(envelope.violations, recordMember, 'violations');
  const rebuiltAdapterErrorSummary = coverage(envelope.adapter_errors, recordMember, 'adapter errors');
  if (canonicalJson(rebuiltViolationSummary) !== canonicalJson(envelope.violation_summary)) {
    throw harnessError('VIOLATION_COUNT_MISMATCH');
  }
  if (canonicalJson(rebuiltAdapterErrorSummary) !== canonicalJson(envelope.adapter_error_summary)) {
    throw harnessError('ADAPTER_ERROR_COUNT_MISMATCH');
  }
  const relationViolationMembers = rebuiltRelations.flatMap((relation) => relation.violated.members
    .map((caseId) => `${relation.rule_id}:${caseId}`)).sort(compareUtf8);
  if (canonicalJson(relationViolationMembers) !== canonicalJson([...rebuiltViolationSummary.members].sort(compareUtf8))) {
    throw harnessError('VIOLATION_RELATION_MISMATCH');
  }
  const traceRelation = rebuiltRelations.find((relation) => relation.rule_id === 'G9');
  const expectedTrace = {
    tolerance: requireFiniteNumber(envelope.trace_reconciliation?.tolerance, 'trace tolerance'),
    held: traceRelation?.held ?? { numerator: 0, denominator: 0, members: [] },
    violated: traceRelation?.violated ?? { numerator: 0, denominator: 0, members: [] },
    observation_members: traceRelation?.observation_members ?? [],
  };
  if (canonicalJson(expectedTrace) !== canonicalJson(envelope.trace_reconciliation)) {
    throw harnessError('TRACE_COUNT_MISMATCH');
  }
  const expectedOutcome = deriveOutcome({
    exitCode: envelope.exit_code,
    stopCondition: envelope.stop_condition,
    relations: rebuiltRelations,
    snapshotClassification: rebuiltSnapshotClassification,
    validation: rebuiltValidation,
    mutations: rebuiltMutations,
    violations: envelope.violations,
    adapterErrors: envelope.adapter_errors,
  });
  if (canonicalJson(expectedOutcome) !== canonicalJson(envelope.outcome)) throw harnessError('OUTCOME_MISMATCH');
  const expectedConclusion = expectedOutcome.status === 'clean' ? BOUNDED_CONCLUSION : null;
  if (envelope.conclusion !== expectedConclusion) throw harnessError('CONCLUSION_MISMATCH');
  if (canonicalJson(normalizeGit(envelope.git)) !== canonicalJson(envelope.git)) throw harnessError('GIT_METADATA_MISMATCH');
  if (!Array.isArray(envelope.untested_areas)
    || MANDATORY_UNTESTED_AREAS.some((item, index) => envelope.untested_areas[index] !== item)
    || new Set(envelope.untested_areas).size !== envelope.untested_areas.length) {
    throw harnessError('UNTESTED_AREAS_MISMATCH');
  }
  if (canonicalJson(envelope.human_attestation) !== canonicalJson({ status: 'not-recorded', owner: 'named-human' })) {
    throw harnessError('HUMAN_ATTESTATION_MISMATCH');
  }
}

function verifyPairAgreement(envelope, jsonText, markdown) {
  let stored;
  try {
    stored = JSON.parse(jsonText);
  } catch (error) {
    throw harnessError('JSON_REOPEN_MISMATCH', error);
  }
  verifyEnvelopeIntegrity(stored);
  if (canonicalJson(stored) !== canonicalJson(envelope)) {
    throw harnessError('PAIR_IDENTITY_MISMATCH');
  }
  if (markdown !== renderAssuranceCase(stored)) throw harnessError('PAIR_MARKDOWN_MISMATCH');
}

/** Re-open and independently verify an already-written JSON/Markdown evidence pair. */
export function verifyEvidencePair(envelope, jsonText, markdown) {
  verifyPairAgreement(envelope, jsonText, markdown);
  return true;
}

function writeClosedTemp(fileOps, tempPath, content, createdPaths) {
  let descriptor;
  createdPaths.add(tempPath);
  try {
    descriptor = fileOps.openSync(tempPath, 'wx');
  } catch (error) {
    if (error?.code === 'EEXIST') createdPaths.delete(tempPath);
    throw error;
  }
  try {
    fileOps.writeFileSync(descriptor, content, { encoding: 'utf8' });
    fileOps.fsyncSync(descriptor);
  } finally {
    fileOps.closeSync(descriptor);
  }
}

function publishCompleteTemp(fileOps, tempPath, finalPath, createdPaths) {
  createdPaths.add(finalPath);
  try {
    fileOps.linkSync(tempPath, finalPath);
  } catch (error) {
    if (error?.code === 'EEXIST') createdPaths.delete(finalPath);
    throw error;
  }
}

/** Publish a verified, fail-clean, no-overwrite JSON/Markdown evidence pair. */
export function writeEvidencePair(envelope, { logsDir, reportsDir, fileOps = fs }) {
  const createdPaths = new Set();
  try {
    verifyEnvelopeIntegrity(envelope);
    requireString(logsDir, 'logsDir');
    requireString(reportsDir, 'reportsDir');
    const jsonPath = path.join(logsDir, `gateproof-${envelope.run_id}.json`);
    const markdownPath = path.join(reportsDir, `gateproof-${envelope.run_id}.md`);
    if (fs.existsSync(jsonPath) || fs.existsSync(markdownPath)) throw harnessError('OUTPUT_COLLISION');

    const token = `${process.pid}-${randomUUID()}`;
    const jsonTemp = path.join(logsDir, `.gateproof-${envelope.run_id}-${token}.json.tmp`);
    const markdownTemp = path.join(reportsDir, `.gateproof-${envelope.run_id}-${token}.md.tmp`);
    const jsonText = `${JSON.stringify(envelope, null, 2)}\n`;
    const markdown = renderAssuranceCase(envelope);

    writeClosedTemp(fileOps, jsonTemp, jsonText, createdPaths);
    writeClosedTemp(fileOps, markdownTemp, markdown, createdPaths);
    verifyPairAgreement(
      envelope,
      fileOps.readFileSync(jsonTemp, 'utf8'),
      fileOps.readFileSync(markdownTemp, 'utf8'),
    );

    publishCompleteTemp(fileOps, jsonTemp, jsonPath, createdPaths);
    publishCompleteTemp(fileOps, markdownTemp, markdownPath, createdPaths);

    const reopenedJson = fileOps.readFileSync(jsonPath, 'utf8');
    const reopenedMarkdown = fileOps.readFileSync(markdownPath, 'utf8');
    verifyPairAgreement(envelope, reopenedJson, reopenedMarkdown);

    fs.unlinkSync(jsonTemp);
    createdPaths.delete(jsonTemp);
    fs.unlinkSync(markdownTemp);
    createdPaths.delete(markdownTemp);
    createdPaths.clear();
    return { jsonPath, markdownPath };
  } catch (error) {
    const cleanupErrors = [];
    for (const createdPath of [...createdPaths].reverse()) {
      try {
        if (fs.existsSync(createdPath) && fs.statSync(createdPath).isFile()) fs.unlinkSync(createdPath);
      } catch (cleanupError) {
        cleanupErrors.push({ path: createdPath, message: cleanupError.message });
      }
    }
    const result = error?.code === 'HARNESS_ERROR' ? error : harnessError('PAIR_WRITE_FAILED', error);
    if (cleanupErrors.length) result.cleanup_errors = cleanupErrors;
    throw result;
  }
}
