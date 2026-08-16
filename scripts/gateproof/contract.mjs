import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVIDENCE_LEVELS = new Set(['book-backed', 'verified-data', 'implementation-snapshot']);
const PROVENANCE_LABELS = new Set(['record', 'model-judgment', 'your-input']);
const TOP_LEVEL_KEYS = new Set([
  'contract_id',
  'contract_version',
  'fixture_domain',
  'allowed_sources',
  'recommendation_order',
  'required_gates',
  'rules',
  'mutation_registry',
  'implementation_snapshot',
  'linked_artifacts',
]);
const SNAPSHOT_KEYS = new Set([
  'contract_version',
  'weights',
  'apply_threshold',
  'consider_floor',
  'gate_zero',
  'soft_timeline_threshold',
  'unsettled',
]);
const GATE_KEYS = new Set(['path', 'min', 'max']);
const RULE_KEYS = new Set(['id', 'evidence_level', 'relation']);
const MUTATION_KEYS = new Set(['id', 'targeted_rules']);
const LINKED_ARTIFACT_KEYS = new Set(['recipe', 'card']);
const WEIGHT_KEYS = new Set(['sponsorship', 'fit', 'role_quality']);
const LINKED_FRONTMATTER_KEYS = Object.freeze([
  'status',
  'todos_open',
  'last_gate',
  'attestation',
  'recipe_version',
  'contract_version',
]);
const LINKED_FRONTMATTER_KEY_SET = new Set(LINKED_FRONTMATTER_KEYS);
const RECIPE_LIFECYCLE_STATUSES = new Set([
  'DRAFT',
  'SPECIFIED',
  'RUNNABLE-SAMPLE',
  'RUNNABLE-LIVE',
  'VERIFIED',
]);
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const YAML_RESERVED_PLAIN_SCALARS = new Set([
  'null', '~', 'true', 'false', 'yes', 'no', 'on', 'off',
]);
const YAML_DOCUMENT_SEPARATOR_PATTERN = /^(?:---|\.\.\.)(?:$|[ \t])/;
const REQUIRED_TOP_LEVEL_KEYS = [...TOP_LEVEL_KEYS];
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APPROVED_ALLOWED_SOURCES = Object.freeze(['record', 'model-judgment', 'your-input']);
const APPROVED_RECOMMENDATION_ORDER = Object.freeze({ Skip: 0, Consider: 1, Apply: 2 });
const APPROVED_GATES = Object.freeze({
  liveness: Object.freeze({ path: 'liveness.factor', min: 0, max: 1 }),
  timeline: Object.freeze({ path: 'timeline.factor', min: 0, max: 1 }),
});
const APPROVED_RULES = new Map([
  ['G1', Object.freeze({ evidence_level: 'book-backed', relation: 'zero-gate-annihilation' })],
  ['G2', Object.freeze({ evidence_level: 'book-backed', relation: 'vote-non-rescue' })],
  ['G3', Object.freeze({ evidence_level: 'book-backed', relation: 'gate-monotonicity' })],
  ['G4', Object.freeze({ evidence_level: 'book-backed', relation: 'gate-commutativity-for-arithmetic' })],
  ['G5', Object.freeze({ evidence_level: 'implementation-snapshot', relation: 'role-permutation-independence' })],
  ['G6', Object.freeze({ evidence_level: 'verified-data', relation: 'provenance-noninterference' })],
  ['G7', Object.freeze({ evidence_level: 'book-backed', relation: 'override-isolation' })],
  ['G8', Object.freeze({ evidence_level: 'verified-data', relation: 'fail-closed-evidence' })],
  ['G9', Object.freeze({ evidence_level: 'verified-data', relation: 'trace-reconciliation' })],
  ['G10', Object.freeze({ evidence_level: 'implementation-snapshot', relation: 'deterministic-decision-content' })],
]);
const APPROVED_MUTATIONS = new Map([
  ['gate-as-vote', Object.freeze(['G1'])],
  ['liveness-ignored', Object.freeze(['G1'])],
  ['timeline-ignored', Object.freeze(['G1'])],
  ['missing-is-healthy', Object.freeze(['G8'])],
  ['invalid-value-clamped', Object.freeze(['G8'])],
  ['override-rewrites-machine', Object.freeze(['G7'])],
  ['provenance-dropped', Object.freeze(['G6'])],
]);
const SNAPSHOT_CLASSIFICATION_DELTA = 0.0001;
const SNAPSHOT_OBSERVED_KEYS = new Set([
  'snapshot_id',
  'snapshot_field',
  'position',
  'observed_composite',
  'observed_machine_recommendation',
]);
const SNAPSHOT_OBSERVATION_KEYS = new Set([
  ...SNAPSHOT_OBSERVED_KEYS,
  'expected_composite',
  'expected_machine_recommendation',
  'status',
]);

function fail(message) {
  throw new TypeError(message);
}

function linkedArtifactFrontmatterError(label, reason) {
  const error = new TypeError(`${label}: invalid linked-artifact frontmatter (${reason})`);
  error.code = 'INVALID_LINKED_ARTIFACT_FRONTMATTER';
  error.reason = reason;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function requireObject(value, label) {
  if (!isPlainObject(value)) fail(`${label} must be an object`);
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${label} must be a nonblank string`);
}

function requireFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} must be a finite number`);
}

function validateKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${label}: unknown key: ${key}`);
  }
}

function validateRequiredKeys(value, keys, label) {
  for (const key of keys) {
    if (!(key in value)) fail(`${label}: missing required key: ${key}`);
  }
}

function uniqueStrings(values, label) {
  if (!Array.isArray(values) || values.length === 0) fail(`${label} must be a non-empty array`);
  const seen = new Set();
  for (const value of values) {
    requireString(value, `${label} entry`);
    if (seen.has(value)) fail(`${label} must not contain duplicates: ${value}`);
    seen.add(value);
  }
}

function validateRequiredGates(value) {
  requireObject(value, 'required_gates');
  validateKeys(value, new Set(['liveness', 'timeline']), 'required_gates');
  validateRequiredKeys(value, ['liveness', 'timeline'], 'required_gates');
  for (const name of ['liveness', 'timeline']) {
    const gate = value[name];
    const label = `required_gates.${name}`;
    requireObject(gate, label);
    validateKeys(gate, GATE_KEYS, label);
    validateRequiredKeys(gate, ['path', 'min', 'max'], label);
    requireString(gate.path, `${label}.path`);
    requireFiniteNumber(gate.min, `${label}.min`);
    requireFiniteNumber(gate.max, `${label}.max`);
    if (gate.min > gate.max) fail(`${label}: min must be <= max`);
    const approved = APPROVED_GATES[name];
    if (gate.path !== approved.path) fail(`${label}.path must be ${approved.path}`);
    if (gate.min !== approved.min || gate.max !== approved.max) fail(`${label} must use range [0, 1]`);
  }
}

function validateRecommendationOrder(value) {
  requireObject(value, 'recommendation_order');
  const expected = ['Skip', 'Consider', 'Apply'];
  validateKeys(value, new Set(expected), 'recommendation_order');
  validateRequiredKeys(value, expected, 'recommendation_order');
  for (const name of expected) {
    if (!Number.isInteger(value[name])) fail(`recommendation_order.${name} must be an integer`);
  }
  if (expected.some((name) => value[name] !== APPROVED_RECOMMENDATION_ORDER[name])) {
    fail('recommendation_order must exactly match Skip=0, Consider=1, Apply=2');
  }
}

function validateRules(value) {
  if (!Array.isArray(value)) fail('rules must be an array');
  if (value.length === 0) fail('rules must not be empty');
  const identifiers = new Set();
  value.forEach((rule, index) => {
    const label = `rules[${index}]`;
    requireObject(rule, label);
    validateKeys(rule, RULE_KEYS, label);
    validateRequiredKeys(rule, ['id', 'evidence_level', 'relation'], label);
    requireString(rule.id, `${label}.id`);
    requireString(rule.relation, `${label}.relation`);
    if (identifiers.has(rule.id)) fail(`duplicate rule id: ${rule.id}`);
    identifiers.add(rule.id);
    if (!EVIDENCE_LEVELS.has(rule.evidence_level)) {
      fail(`${label}.evidence_level: unknown evidence level: ${rule.evidence_level}`);
    }
  });
  if (identifiers.size !== APPROVED_RULES.size
    || [...identifiers].some((identifier) => !APPROVED_RULES.has(identifier))) {
    fail('rules must declare exact evaluator registry G1-G10');
  }
  for (const rule of value) {
    const approved = APPROVED_RULES.get(rule.id);
    if (rule.relation !== approved.relation) fail(`${rule.id} relation must be ${approved.relation}`);
    if (rule.evidence_level !== approved.evidence_level) {
      fail(`${rule.id} evidence_level must be ${approved.evidence_level}`);
    }
  }
}

function validateMutationRegistry(value) {
  if (!Array.isArray(value) || value.length !== APPROVED_MUTATIONS.size) {
    fail('mutation_registry must exactly match the seven approved mutations');
  }
  const identifiers = new Set();
  for (const [index, mutation] of value.entries()) {
    const label = `mutation_registry[${index}]`;
    requireObject(mutation, label);
    validateKeys(mutation, MUTATION_KEYS, label);
    validateRequiredKeys(mutation, ['id', 'targeted_rules'], label);
    requireString(mutation.id, `${label}.id`);
    if (identifiers.has(mutation.id)) fail(`duplicate mutation id: ${mutation.id}`);
    identifiers.add(mutation.id);
    uniqueStrings(mutation.targeted_rules, `${label}.targeted_rules`);
    const approved = APPROVED_MUTATIONS.get(mutation.id);
    if (!approved) fail('mutation_registry must exactly match the seven approved mutations');
    if (canonicalJson(mutation.targeted_rules) !== canonicalJson(approved)) {
      fail(`${mutation.id} targeted_rules must exactly match ${approved.join(', ')}`);
    }
  }
  if ([...APPROVED_MUTATIONS.keys()].some((identifier) => !identifiers.has(identifier))) {
    fail('mutation_registry must exactly match the seven approved mutations');
  }
}

function validateSnapshot(value) {
  requireObject(value, 'implementation_snapshot');
  validateKeys(value, SNAPSHOT_KEYS, 'implementation_snapshot');
  validateRequiredKeys(value, [...SNAPSHOT_KEYS], 'implementation_snapshot');
  requireString(value.contract_version, 'implementation_snapshot.contract_version');
  requireObject(value.weights, 'implementation_snapshot.weights');
  validateKeys(value.weights, WEIGHT_KEYS, 'implementation_snapshot.weights');
  validateRequiredKeys(value.weights, [...WEIGHT_KEYS], 'implementation_snapshot.weights');
  for (const key of WEIGHT_KEYS) requireFiniteNumber(value.weights[key], `implementation_snapshot.weights.${key}`);
  for (const key of ['apply_threshold', 'consider_floor', 'gate_zero', 'soft_timeline_threshold']) {
    requireFiniteNumber(value[key], `implementation_snapshot.${key}`);
  }
  uniqueStrings(value.unsettled, 'implementation_snapshot.unsettled');
}

function validateLinkedArtifacts(value) {
  requireObject(value, 'linked_artifacts');
  validateKeys(value, LINKED_ARTIFACT_KEYS, 'linked_artifacts');
  validateRequiredKeys(value, [...LINKED_ARTIFACT_KEYS], 'linked_artifacts');
  requireString(value.recipe, 'linked_artifacts.recipe');
  requireString(value.card, 'linked_artifacts.card');
}

/** Return a stable JSON encoding for JSON-compatible values. */
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('canonical JSON does not support non-finite numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail(`canonical JSON does not support ${typeof value}`);
}

export function sha256(value) {
  const source = typeof value === 'string' ? value : canonicalJson(value);
  return createHash('sha256').update(source).digest('hex');
}

function ensureSafeText(value, label, reason = 'UNSAFE_SCALAR') {
  if (/\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}/u.test(value)) {
    throw linkedArtifactFrontmatterError(label, reason);
  }
}

function ensureSafeSourceText(value, label) {
  const withoutPermittedStructure = value.replaceAll('\n', '').replaceAll('\t', '');
  ensureSafeText(withoutPermittedStructure, label, 'CONTROL_OR_SEPARATOR_CHARACTER');
}

function parseSafeStringScalar(rawValue, label, key) {
  if (rawValue === 'null') return null;
  let value;
  if (rawValue.startsWith('"')) {
    try {
      value = JSON.parse(rawValue);
    } catch {
      throw linkedArtifactFrontmatterError(label, `MALFORMED_${key.toUpperCase()}`);
    }
    if (typeof value !== 'string') {
      throw linkedArtifactFrontmatterError(label, `INVALID_${key.toUpperCase()}_TYPE`);
    }
  } else if (rawValue.startsWith("'")) {
    if (!rawValue.endsWith("'") || rawValue.length < 2) {
      throw linkedArtifactFrontmatterError(label, `MALFORMED_${key.toUpperCase()}`);
    }
    const interior = rawValue.slice(1, -1);
    if (interior.replaceAll("''", '').includes("'")) {
      throw linkedArtifactFrontmatterError(label, `MALFORMED_${key.toUpperCase()}`);
    }
    value = interior.replaceAll("''", "'");
  } else {
    const normalized = rawValue.toLowerCase();
    if (YAML_RESERVED_PLAIN_SCALARS.has(normalized)
      || !/[A-Za-z]/.test(rawValue)
      || !/^[A-Za-z0-9][A-Za-z0-9._/@:+ -]*$/.test(rawValue)) {
      throw linkedArtifactFrontmatterError(label, `UNSAFE_${key.toUpperCase()}`);
    }
    value = rawValue;
  }
  ensureSafeText(value, label);
  if (value.trim() === '') throw linkedArtifactFrontmatterError(label, `BLANK_${key.toUpperCase()}`);
  return value;
}

function parseLinkedFrontmatterValue(key, rawValue, label) {
  if (rawValue === '') throw linkedArtifactFrontmatterError(label, `BLANK_${key.toUpperCase()}`);
  if (key === 'status') {
    if (!RECIPE_LIFECYCLE_STATUSES.has(rawValue)) {
      throw linkedArtifactFrontmatterError(label, 'INVALID_STATUS');
    }
    return rawValue;
  }
  if (key === 'todos_open') {
    if (!/^(?:0|[1-9]\d*)$/.test(rawValue)) {
      throw linkedArtifactFrontmatterError(label, 'INVALID_TODOS_OPEN');
    }
    const value = Number(rawValue);
    if (!Number.isSafeInteger(value)) throw linkedArtifactFrontmatterError(label, 'INVALID_TODOS_OPEN');
    return value;
  }
  if (key === 'last_gate' || key === 'attestation') {
    return parseSafeStringScalar(rawValue, label, key);
  }
  if (!SEMVER_PATTERN.test(rawValue)) {
    throw linkedArtifactFrontmatterError(label, `INVALID_${key.toUpperCase()}`);
  }
  return rawValue;
}

/** Parse and validate the complete leading flat lifecycle frontmatter used by linked Markdown artifacts. */
export function parseLinkedArtifactFrontmatter(source, label = 'linked artifact') {
  if (typeof source !== 'string') throw linkedArtifactFrontmatterError(label, 'SOURCE_NOT_TEXT');
  const normalized = source.replaceAll('\r\n', '\n');
  ensureSafeSourceText(normalized, label);
  const lines = normalized.split('\n');
  if (lines[0] !== '---') throw linkedArtifactFrontmatterError(label, 'MISSING_OPENING_DELIMITER');
  const closingIndex = lines.indexOf('---', 1);
  if (closingIndex === -1) throw linkedArtifactFrontmatterError(label, 'MISSING_CLOSING_DELIMITER');

  const keys = new Set();
  const frontmatter = {};
  for (const line of lines.slice(1, closingIndex)) {
    ensureSafeText(line, label, 'CONTROL_OR_FORMAT_CHARACTER');
    if (line === '') continue;
    if (/^[ \t]/.test(line)) throw linkedArtifactFrontmatterError(label, 'NON_FLAT_MAPPING');
    if (line.startsWith('#')) continue;
    const match = /^([a-z_]+): *(.*)$/.exec(line);
    if (!match) throw linkedArtifactFrontmatterError(label, 'MALFORMED_MAPPING_ENTRY');
    const [, key, rawValue] = match;
    if (!LINKED_FRONTMATTER_KEY_SET.has(key)) {
      throw linkedArtifactFrontmatterError(label, 'UNKNOWN_KEY');
    }
    if (keys.has(key)) {
      throw linkedArtifactFrontmatterError(label, 'DUPLICATE_KEY');
    }
    keys.add(key);
    frontmatter[key] = parseLinkedFrontmatterValue(key, rawValue.trimEnd(), label);
  }
  for (const key of LINKED_FRONTMATTER_KEYS) {
    if (!keys.has(key)) throw linkedArtifactFrontmatterError(label, `MISSING_${key.toUpperCase()}`);
  }

  const bodyLines = lines.slice(closingIndex + 1);
  if (bodyLines.some((line) => YAML_DOCUMENT_SEPARATOR_PATTERN.test(line))) {
    throw linkedArtifactFrontmatterError(label, 'EXTRA_DOCUMENT_DELIMITER');
  }
  const firstBodyLine = bodyLines.find((line) => (
    line.trim() !== '' && !line.trimStart().startsWith('#')
  ));
  if (firstBodyLine?.startsWith('%')) {
    throw linkedArtifactFrontmatterError(label, 'EXTRA_DOCUMENT_DELIMITER');
  }
  return frontmatter;
}

/** Compare text by raw UTF-8 bytes so canonical ordering never depends on process locale. */
export function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(String(left), 'utf8'), Buffer.from(String(right), 'utf8'));
}

/** Validate and return a normative GateProof contract without adding defaults. */
export function validateContract(value) {
  requireObject(value, 'contract');
  validateKeys(value, TOP_LEVEL_KEYS, 'contract');
  validateRequiredKeys(value, REQUIRED_TOP_LEVEL_KEYS, 'contract');
  requireString(value.contract_id, 'contract_id');
  requireString(value.contract_version, 'contract_version');
  if (!SEMVER_PATTERN.test(value.contract_version)) fail('contract_version must be a semantic version');
  requireString(value.fixture_domain, 'fixture_domain');
  uniqueStrings(value.allowed_sources, 'allowed_sources');
  if (value.allowed_sources.length !== APPROVED_ALLOWED_SOURCES.length
    || value.allowed_sources.some((source, index) => source !== APPROVED_ALLOWED_SOURCES[index])) {
    fail('allowed_sources must exactly match record, model-judgment, your-input');
  }
  for (const source of value.allowed_sources) {
    if (!PROVENANCE_LABELS.has(source)) fail(`allowed_sources: unknown source label: ${source}`);
  }
  validateRecommendationOrder(value.recommendation_order);
  validateRequiredGates(value.required_gates);
  validateRules(value.rules);
  validateMutationRegistry(value.mutation_registry);
  validateSnapshot(value.implementation_snapshot);
  if (value.implementation_snapshot.contract_version !== value.contract_version) {
    fail('implementation_snapshot.contract_version must equal contract_version');
  }
  validateLinkedArtifacts(value.linked_artifacts);
  return value;
}

function snapshotRecommendation(snapshot, composite, gateFactors) {
  if (gateFactors.liveness <= snapshot.gate_zero || gateFactors.timeline <= snapshot.gate_zero) return 'Skip';
  const thresholdRecommendation = composite >= snapshot.apply_threshold
    ? 'Apply'
    : composite >= snapshot.consider_floor ? 'Consider' : 'Skip';
  return thresholdRecommendation === 'Apply' && gateFactors.timeline < snapshot.soft_timeline_threshold
    ? 'Consider'
    : thresholdRecommendation;
}

function normalizedSnapshotComposite(value, label) {
  const normalized = Number(value.toFixed(4));
  if (!Number.isFinite(normalized)) fail(`${label} must be finite`);
  return normalized;
}

/** Derive the exact independent v1 snapshot-classification domain from contract semantics. */
export function deriveSnapshotClassificationRegistry(contractValue) {
  const contract = validateContract(contractValue);
  const snapshot = contract.implementation_snapshot;
  const standardGates = Object.freeze({ liveness: 1, timeline: 1 });
  const softTarget = normalizedSnapshotComposite(
    snapshot.apply_threshold + SNAPSHOT_CLASSIFICATION_DELTA,
    'soft-timeline target',
  );
  const maximumVoteSum = Object.values(snapshot.weights).reduce((sum, weight) => sum + Math.max(0, weight), 0);
  const minimumFeasibleTimeline = softTarget / maximumVoteSum;
  const softTimeline = normalizedSnapshotComposite(
    (Math.max(snapshot.gate_zero, minimumFeasibleTimeline) + snapshot.soft_timeline_threshold) / 2,
    'soft-timeline witness',
  );
  if (!(softTimeline > snapshot.gate_zero
    && softTimeline > minimumFeasibleTimeline
    && softTimeline < snapshot.soft_timeline_threshold)) {
    fail('soft-timeline witness must be feasible and strictly below soft_timeline_threshold');
  }
  const specifications = [
    ['SNAPSHOT:consider-floor:below', 'consider_floor', 'below', snapshot.consider_floor - SNAPSHOT_CLASSIFICATION_DELTA, standardGates],
    ['SNAPSHOT:consider-floor:at', 'consider_floor', 'at', snapshot.consider_floor, standardGates],
    ['SNAPSHOT:consider-floor:above', 'consider_floor', 'above', snapshot.consider_floor + SNAPSHOT_CLASSIFICATION_DELTA, standardGates],
    ['SNAPSHOT:apply-threshold:below', 'apply_threshold', 'below', snapshot.apply_threshold - SNAPSHOT_CLASSIFICATION_DELTA, standardGates],
    ['SNAPSHOT:apply-threshold:at', 'apply_threshold', 'at', snapshot.apply_threshold, standardGates],
    ['SNAPSHOT:apply-threshold:above', 'apply_threshold', 'above', snapshot.apply_threshold + SNAPSHOT_CLASSIFICATION_DELTA, standardGates],
    [
      'SNAPSHOT:soft-timeline:above-apply-threshold',
      'soft_timeline_threshold',
      'above-apply-threshold',
      softTarget,
      Object.freeze({ liveness: 1, timeline: softTimeline }),
    ],
  ];
  const registry = specifications.map(([snapshotId, snapshotField, position, composite, gateFactors]) => {
    const expectedComposite = normalizedSnapshotComposite(composite, snapshotId);
    return Object.freeze({
      snapshot_id: snapshotId,
      snapshot_field: snapshotField,
      position,
      role_id: snapshotId.toLowerCase().replaceAll(':', '-'),
      expected_composite: expectedComposite,
      expected_machine_recommendation: snapshotRecommendation(snapshot, expectedComposite, gateFactors),
      liveness_factor: gateFactors.liveness,
      timeline_factor: gateFactors.timeline,
    });
  });
  const expectedRecommendations = ['Skip', 'Consider', 'Consider', 'Consider', 'Apply', 'Apply', 'Consider'];
  if (registry.length !== 7
    || registry.some((item, index) => item.expected_machine_recommendation !== expectedRecommendations[index])
    || !(registry[0].expected_composite < snapshot.consider_floor)
    || registry[1].expected_composite !== snapshot.consider_floor
    || !(registry[2].expected_composite > snapshot.consider_floor
      && registry[2].expected_composite < snapshot.apply_threshold)
    || !(registry[3].expected_composite < snapshot.apply_threshold
      && registry[3].expected_composite >= snapshot.consider_floor)
    || registry[4].expected_composite !== snapshot.apply_threshold
    || !(registry[5].expected_composite > snapshot.apply_threshold)
    || !(registry[6].expected_composite > snapshot.apply_threshold)) {
    fail('implementation snapshot cannot produce the exact normative classification domain');
  }
  return Object.freeze(registry);
}

/** Derive expected fields and status solely from the contract plus observed scorer outputs. */
export function deriveSnapshotClassification(contractValue, observedValues) {
  const registry = deriveSnapshotClassificationRegistry(contractValue);
  if (!Array.isArray(observedValues) || observedValues.length !== registry.length) {
    fail('snapshot classification must exactly match the normative domain');
  }
  const observations = observedValues.map((observed, index) => {
    const label = `snapshot observation ${index}`;
    requireObject(observed, label);
    validateKeys(observed, SNAPSHOT_OBSERVED_KEYS, label);
    validateRequiredKeys(observed, [...SNAPSHOT_OBSERVED_KEYS], label);
    const expected = registry[index];
    if (observed.snapshot_id !== expected.snapshot_id
      || observed.snapshot_field !== expected.snapshot_field
      || observed.position !== expected.position) {
      fail('snapshot classification must exactly match the normative domain');
    }
    if (observed.observed_composite !== null) {
      requireFiniteNumber(observed.observed_composite, `${label}.observed_composite`);
    }
    if (observed.observed_machine_recommendation !== null) {
      requireString(observed.observed_machine_recommendation, `${label}.observed_machine_recommendation`);
    }
    const status = observed.observed_composite === expected.expected_composite
      && observed.observed_machine_recommendation === expected.expected_machine_recommendation
      ? 'held'
      : 'violated';
    return {
      snapshot_id: expected.snapshot_id,
      snapshot_field: expected.snapshot_field,
      position: expected.position,
      expected_composite: expected.expected_composite,
      observed_composite: observed.observed_composite,
      expected_machine_recommendation: expected.expected_machine_recommendation,
      observed_machine_recommendation: observed.observed_machine_recommendation,
      status,
    };
  });
  const heldMembers = observations.filter((item) => item.status === 'held').map((item) => item.snapshot_id);
  const violatedMembers = observations.filter((item) => item.status === 'violated').map((item) => item.snapshot_id);
  return {
    observations,
    held: { numerator: heldMembers.length, denominator: observations.length, members: heldMembers },
    violated: { numerator: violatedMembers.length, denominator: observations.length, members: violatedMembers },
  };
}

/** Reject caller-supplied expected fields, statuses, summaries, or domains that contradict the contract. */
export function reconcileSnapshotClassification(contractValue, supplied) {
  requireObject(supplied, 'snapshot classification');
  validateKeys(supplied, new Set(['observations', 'held', 'violated']), 'snapshot classification');
  validateRequiredKeys(supplied, ['observations', 'held', 'violated'], 'snapshot classification');
  if (!Array.isArray(supplied.observations)) fail('snapshot classification observations must be an array');
  const observedValues = supplied.observations.map((observation, index) => {
    const label = `snapshot observation ${index}`;
    requireObject(observation, label);
    validateKeys(observation, SNAPSHOT_OBSERVATION_KEYS, label);
    validateRequiredKeys(observation, [...SNAPSHOT_OBSERVATION_KEYS], label);
    return Object.fromEntries([...SNAPSHOT_OBSERVED_KEYS].map((key) => [key, observation[key]]));
  });
  const derived = deriveSnapshotClassification(contractValue, observedValues);
  if (canonicalJson(supplied) !== canonicalJson(derived)) {
    fail('snapshot classification contradicts the normative derivation');
  }
  return derived;
}

/** Read, parse, and validate a JSON contract at a path relative to the repository root. */
export function loadContract(filePath) {
  requireString(filePath, 'filePath');
  const resolved = path.resolve(REPOSITORY_ROOT, filePath);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw new Error(`unable to load contract ${filePath}: ${error.message}`, { cause: error });
  }
  return validateContract(parsed);
}

/** Fingerprint a declared, sorted source set without reading undeclared files. */
export function fingerprintSourceSet(root, paths) {
  requireString(root, 'root');
  if (!Array.isArray(paths) || paths.length === 0) fail('paths must be a non-empty array');
  const rootPath = path.resolve(root);
  const files = [...new Set(paths)].map((entry) => {
    requireString(entry, 'source path');
    if (path.isAbsolute(entry)) fail(`source path must be relative: ${entry}`);
    const normalized = path.posix.normalize(entry.replaceAll(path.sep, '/'));
    if (normalized === '..' || normalized.startsWith('../')) fail(`source path escapes root: ${entry}`);
    const absolute = path.resolve(rootPath, normalized);
    if (path.relative(rootPath, absolute).startsWith('..')) fail(`source path escapes root: ${entry}`);
    if (!fs.statSync(absolute).isFile()) fail(`source path is not a file: ${entry}`);
    return { path: normalized, sha256: sha256(fs.readFileSync(absolute, 'utf8')) };
  }).sort((left, right) => compareUtf8(left.path, right.path));
  if (files.length !== paths.length) fail('paths must not contain duplicates');
  return { files, fingerprint: sha256(files) };
}

function compare(expected, observed, pathLabel, mismatches) {
  if (expected === undefined || observed === undefined) {
    if (!Object.is(expected, observed)) mismatches.push({ path: pathLabel, expected, observed });
    return;
  }
  if (Array.isArray(expected) || Array.isArray(observed)) {
    if (canonicalJson(expected) !== canonicalJson(observed)) mismatches.push({ path: pathLabel, expected, observed });
    return;
  }
  if (isPlainObject(expected) && isPlainObject(observed)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(observed)]);
    for (const key of [...keys].sort()) compare(expected[key], observed[key], `${pathLabel}.${key}`, mismatches);
    return;
  }
  if (!Object.is(expected, observed)) mismatches.push({ path: pathLabel, expected, observed });
}

/** Compare declared implementation, recipe, card, and fixture-domain versions to a contract. */
export function checkDrift(contract, implementation, linkedVersions) {
  validateContract(contract);
  requireObject(implementation, 'implementation');
  requireObject(linkedVersions, 'linkedVersions');
  const mismatches = [];
  if (implementation.contract_version !== contract.contract_version) {
    mismatches.push({ path: 'implementation.contract_version', expected: contract.contract_version, observed: implementation.contract_version });
  }
  compare(contract.implementation_snapshot, implementation.implementation_snapshot, 'implementation_snapshot', mismatches);
  for (const name of ['recipe', 'card']) {
    if (linkedVersions[name] !== contract.contract_version) {
      mismatches.push({
        path: `linked_artifacts.${name}.contract_version`,
        expected: contract.contract_version,
        observed: linkedVersions[name],
      });
    }
  }
  if (linkedVersions.fixture_domain !== contract.fixture_domain) {
    mismatches.push({ path: 'fixture_domain', expected: contract.fixture_domain, observed: linkedVersions.fixture_domain });
  }
  return { ok: mismatches.length === 0, mismatches };
}
