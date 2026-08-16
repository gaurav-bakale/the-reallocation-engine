import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canonicalJson,
  compareUtf8,
  sha256,
  validateContract,
} from './contract.mjs';

const DEFAULT_NAMED_CASES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/named-cases.json');
const REPRESENTATIVE_VALUES = Object.freeze({
  votes: Object.freeze([0, 0.5, 1]),
  gates: Object.freeze([0, 0.05, 0.5, 1]),
  invalid_classes: Object.freeze(['missing', 'nonnumeric', 'nonfinite', 'negative', 'above-one', 'malformed']),
});
const TRANSFORMATION_ORDER = Object.freeze([
  'G1:liveness-zero',
  'G1:timeline-zero',
  'G2:liveness-closed-votes',
  'G2:timeline-closed-votes',
  'G3:liveness-lowered',
  'G3:timeline-lowered',
  'G4:swap-gates',
  'G5:reverse-batch',
  'G6:change-source',
  'G7:add-override',
  'G7:blank-override-reason',
  'G8:invalid-required-gate',
]);
const SNAPSHOT_CLASSIFICATION_ORDER = Object.freeze([
  'SNAPSHOT:consider-floor:below',
  'SNAPSHOT:consider-floor:at',
  'SNAPSHOT:consider-floor:above',
  'SNAPSHOT:apply-threshold:below',
  'SNAPSHOT:apply-threshold:at',
  'SNAPSHOT:apply-threshold:above',
  'SNAPSHOT:soft-timeline:above-apply-threshold',
]);
const SNAPSHOT_DELTA = 0.0001;

function clone(value) {
  return structuredClone(value);
}

function stableValue(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) return Number.isNaN(value) ? '<NaN>' : value > 0 ? '<Infinity>' : '<-Infinity>';
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function roleIds(value) {
  return (Array.isArray(value) ? value : [value]).map((role) => role.role_id).join(',');
}

function pairSortKey(pair) {
  return canonicalJson({
    pair_id: pair.pair_id,
    relation_id: pair.relation_id,
    fixture_class: pair.fixture_class,
    value_class: pair.value_class,
    base_ids: roleIds(pair.base),
    transformed_ids: roleIds(pair.transformed),
    transformed: stableValue(pair.transformed),
  });
}

function roleTemplate(roleId) {
  return {
    role_id: roleId,
    company: 'Aster Public Test Company',
    title: 'Synthetic Evidence Analyst',
    sponsorship: { p: 0.5, tier: 'Proven', source: 'record' },
    fit: { p: 0.5, source: 'model-judgment' },
    role_quality: { p: 0.5, source: 'record' },
    liveness: { factor: 1, source: 'record' },
    timeline: { factor: 1, source: 'your-input' },
  };
}

function addPair(pairs, relationId, witnessId, base, transformed, fixtureClass, valueClass) {
  pairs.push({
    pair_id: `${relationId}:${witnessId}`,
    relation_id: relationId,
    fixture_class: fixtureClass,
    value_class: valueClass,
    base: clone(base),
    transformed: clone(transformed),
  });
}

/** Read fictional reviewer-readable cases without applying scorer defaults. */
export function loadNamedCases(filePath) {
  const resolved = path.resolve(filePath);
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length === 0) throw new TypeError('named cases must be a non-empty array');
  const roles = parsed.map((role) => clone(role)).sort((left, right) => compareUtf8(left.role_id, right.role_id));
  const identifiers = new Set();
  for (const role of roles) {
    if (role == null || typeof role !== 'object' || Array.isArray(role)) throw new TypeError('named case must be an object');
    if (typeof role.role_id !== 'string' || !role.role_id.trim()) throw new TypeError('named case role_id must be nonblank');
    if (identifiers.has(role.role_id)) throw new TypeError(`duplicate named case role_id: ${role.role_id}`);
    identifiers.add(role.role_id);
  }
  return roles;
}

function generateGrid(contract) {
  const entries = [];
  const gateBoundaryValues = new Set([
    contract.implementation_snapshot.gate_zero,
    ...Object.values(contract.required_gates).flatMap(({ min, max }) => [min, max]),
  ]);
  for (const [sponsorshipIndex, sponsorship] of REPRESENTATIVE_VALUES.votes.entries()) {
    for (const [fitIndex, fit] of REPRESENTATIVE_VALUES.votes.entries()) {
      for (const [qualityIndex, roleQuality] of REPRESENTATIVE_VALUES.votes.entries()) {
        for (const [livenessIndex, liveness] of REPRESENTATIVE_VALUES.gates.entries()) {
          for (const [timelineIndex, timeline] of REPRESENTATIVE_VALUES.gates.entries()) {
            const role = roleTemplate(`grid-s${sponsorshipIndex}-f${fitIndex}-q${qualityIndex}-l${livenessIndex}-t${timelineIndex}`);
            role.sponsorship.p = sponsorship;
            role.fit.p = fit;
            role.role_quality.p = roleQuality;
            role.liveness.factor = liveness;
            role.timeline.factor = timeline;
            const isBoundary = [sponsorship, fit, roleQuality].some((value) => value === 0 || value === 1)
              || [liveness, timeline].some((value) => gateBoundaryValues.has(value));
            entries.push({
              role,
              metadata: {
                fixture_class: 'generated',
                value_class: isBoundary ? 'boundary' : 'interior',
              },
            });
          }
        }
      }
    }
  }
  return entries;
}

function generateBoundaryRole(roleId, targetComposite, weights, allocationOrder, gates = {}) {
  const role = roleTemplate(roleId);
  role.liveness.factor = gates.liveness ?? 1;
  role.timeline.factor = gates.timeline ?? 1;
  const gateProduct = role.liveness.factor * role.timeline.factor;
  if (!(gateProduct > 0)) throw new TypeError(`cannot generate recommendation boundary: ${roleId}`);
  let remaining = targetComposite / gateProduct;
  for (const factor of allocationOrder) role[factor].p = 0;
  for (const factor of allocationOrder) {
    const weight = weights[factor];
    if (weight <= 0 || remaining <= Number.EPSILON) continue;
    const value = Math.min(1, remaining / weight);
    role[factor].p = value;
    remaining -= value * weight;
  }
  if (Math.abs(remaining) > 1e-12) throw new TypeError(`cannot generate recommendation boundary: ${roleId}`);
  return role;
}

function generateSnapshotClassification(contract, allocationOrder) {
  const snapshot = contract.implementation_snapshot;
  const definitions = [
    ['SNAPSHOT:consider-floor:below', 'consider_floor', 'below', snapshot.consider_floor - SNAPSHOT_DELTA],
    ['SNAPSHOT:consider-floor:at', 'consider_floor', 'at', snapshot.consider_floor],
    ['SNAPSHOT:consider-floor:above', 'consider_floor', 'above', snapshot.consider_floor + SNAPSHOT_DELTA],
    ['SNAPSHOT:apply-threshold:below', 'apply_threshold', 'below', snapshot.apply_threshold - SNAPSHOT_DELTA],
    ['SNAPSHOT:apply-threshold:at', 'apply_threshold', 'at', snapshot.apply_threshold],
    ['SNAPSHOT:apply-threshold:above', 'apply_threshold', 'above', snapshot.apply_threshold + SNAPSHOT_DELTA],
  ].map(([snapshotId, snapshotField, position, targetComposite]) => ({
    snapshot_id: snapshotId,
    snapshot_field: snapshotField,
    position,
    target_composite: Number(targetComposite.toFixed(4)),
    role: generateBoundaryRole(
      snapshotId.toLowerCase().replaceAll(':', '-'),
      targetComposite,
      snapshot.weights,
      allocationOrder,
    ),
  }));
  const softTimeline = 0.5;
  if (!(softTimeline > snapshot.gate_zero && softTimeline < snapshot.soft_timeline_threshold)) {
    throw new TypeError('declared soft-timeline snapshot witness is outside the implementation snapshot');
  }
  const softTarget = Number((snapshot.apply_threshold + SNAPSHOT_DELTA).toFixed(4));
  definitions.push({
    snapshot_id: 'SNAPSHOT:soft-timeline:above-apply-threshold',
    snapshot_field: 'soft_timeline_threshold',
    position: 'above-apply-threshold',
    target_composite: softTarget,
    role: generateBoundaryRole(
      'snapshot-soft-timeline-above-apply-threshold',
      softTarget,
      snapshot.weights,
      allocationOrder,
      { timeline: softTimeline },
    ),
  });
  if (canonicalJson(definitions.map((item) => item.snapshot_id)) !== canonicalJson(SNAPSHOT_CLASSIFICATION_ORDER)) {
    throw new TypeError('snapshot classification order drifted');
  }
  return definitions;
}

function generateRelationPairs(named, contract) {
  const pairs = [];
  const healthy = clone(named.find((role) => role.role_id === 'named-ch11-proven-sponsor'));
  delete healthy.override;

  for (const gate of ['liveness', 'timeline']) {
    const transformed = clone(healthy);
    transformed[gate].factor = 0;
    addPair(pairs, 'G1', `${gate}-zero`, healthy, transformed, 'named', 'boundary');
  }

  for (const gate of ['liveness', 'timeline']) {
    const closed = clone(healthy);
    closed[gate].factor = 0;
    closed.sponsorship.p = 0;
    closed.fit.p = 0;
    closed.role_quality.p = 0;
    for (const vote of ['sponsorship', 'fit', 'role_quality']) {
      for (const value of REPRESENTATIVE_VALUES.votes) {
        const transformed = clone(closed);
        transformed[vote].p = value;
        addPair(pairs, 'G2', `${gate}-closed:${vote}:${value}`, closed, transformed, 'named',
          value === 0 || value === 1 ? 'boundary' : 'interior');
      }
    }
  }

  for (const gate of ['liveness', 'timeline']) {
    for (const higher of REPRESENTATIVE_VALUES.gates) {
      for (const lower of REPRESENTATIVE_VALUES.gates.filter((value) => value < higher)) {
        const base = clone(healthy);
        base[gate].factor = higher;
        const transformed = clone(base);
        transformed[gate].factor = lower;
        const boundaryValues = new Set([0, 1, contract.implementation_snapshot.gate_zero]);
        addPair(pairs, 'G3', `${gate}-lowered:${higher}-to-${lower}`, base, transformed, 'named',
          boundaryValues.has(higher) || boundaryValues.has(lower) ? 'boundary' : 'interior');
      }
    }
  }

  for (const [leftIndex, left] of REPRESENTATIVE_VALUES.gates.entries()) {
    for (const right of REPRESENTATIVE_VALUES.gates.slice(leftIndex + 1)) {
      const unswapped = clone(healthy);
      unswapped.liveness.factor = left;
      unswapped.timeline.factor = right;
      const swapped = clone(unswapped);
      [swapped.liveness.factor, swapped.timeline.factor] = [unswapped.timeline.factor, unswapped.liveness.factor];
      const boundaryValues = new Set([0, 1, contract.implementation_snapshot.gate_zero]);
      addPair(pairs, 'G4', `gate-swap:${left}-${right}`, unswapped, swapped, 'named',
        boundaryValues.has(left) || boundaryValues.has(right) ? 'boundary' : 'interior');
    }
  }

  const batch = named.map((role) => clone(role));
  addPair(pairs, 'G5', 'reverse-named-batch', batch, [...batch].reverse(), 'named', 'interior');

  for (const factor of ['sponsorship', 'fit', 'role_quality', 'liveness', 'timeline']) {
    for (const from of contract.allowed_sources) {
      for (const to of contract.allowed_sources.filter((source) => source !== from)) {
        const base = clone(healthy);
        base[factor].source = from;
        const transformed = clone(base);
        transformed[factor].source = to;
        addPair(pairs, 'G6', `${factor}-source:${from}-to-${to}`, base, transformed, 'named', 'interior');
      }
    }
  }

  const noOverride = clone(named.find((role) => role.role_id === 'named-documented-override'));
  const documentedOverride = clone(noOverride);
  delete noOverride.override;
  addPair(pairs, 'G7', 'documented-override', noOverride, documentedOverride, 'named', 'interior');
  const closedWithoutOverride = clone(named.find((role) => role.role_id === 'named-ghost-posting'));
  const closedWithOverride = clone(closedWithoutOverride);
  closedWithOverride.override = { decision: 'Apply', reason: 'A fictional reviewer recorded private counterevidence.' };
  addPair(pairs, 'G7', 'closed-gate-override', closedWithoutOverride, closedWithOverride, 'named', 'boundary');
  const blankReason = clone(healthy);
  blankReason.override = { decision: 'Apply', reason: '   ' };
  addPair(pairs, 'G7', 'blank-override-reason', healthy, blankReason, 'named', 'interior');

  const invalidValues = new Map([
    ['nonnumeric', '0.5'],
    ['nonfinite', Number.POSITIVE_INFINITY],
    ['negative', -0.01],
    ['above-one', 1.01],
    ['malformed', null],
  ]);
  for (const gate of ['liveness', 'timeline']) {
    for (const validationClass of REPRESENTATIVE_VALUES.invalid_classes) {
      const transformed = clone(healthy);
      transformed.role_id = `invalid-${gate}-${validationClass}`;
      if (validationClass === 'missing') delete transformed[gate];
      else if (validationClass === 'malformed') transformed[gate] = invalidValues.get(validationClass);
      else transformed[gate].factor = invalidValues.get(validationClass);
      addPair(pairs, 'G8', `${gate}:${validationClass}`, healthy, transformed, 'generated',
        validationClass === 'negative' || validationClass === 'above-one' ? 'boundary' : 'interior');
    }
  }

  const sorted = pairs.sort((left, right) => (
    compareUtf8(left.relation_id.padStart(3, '0'), right.relation_id.padStart(3, '0'))
    || compareUtf8(pairSortKey(left), pairSortKey(right))
  ));
  const identifiers = sorted.map((pair) => pair.pair_id);
  if (new Set(identifiers).size !== identifiers.length) throw new TypeError('relation pair identifiers must be unique');
  return sorted;
}

/** Build the finite, deterministic GateProof v1 role and relation domain. */
export function generateCases(contract) {
  validateContract(contract);
  const named = loadNamedCases(DEFAULT_NAMED_CASES);
  const namedFixtureFingerprint = sha256(named);
  const recommendationBoundaries = [
    { boundary_id: 'consider-floor', composite: contract.implementation_snapshot.consider_floor },
    { boundary_id: 'apply-threshold', composite: contract.implementation_snapshot.apply_threshold },
  ];
  const boundaryAllocationOrder = Object.keys(contract.implementation_snapshot.weights).sort();
  const snapshotClassification = generateSnapshotClassification(contract, boundaryAllocationOrder);
  const definitionWithoutFingerprint = {
    fixture_domain: contract.fixture_domain,
    representative_values: clone(REPRESENTATIVE_VALUES),
    recommendation_boundaries: recommendationBoundaries,
    boundary_allocation_order: boundaryAllocationOrder,
    snapshot_classification_order: [...SNAPSHOT_CLASSIFICATION_ORDER],
    snapshot_classification_cases: snapshotClassification.map((item) => ({
      snapshot_id: item.snapshot_id,
      snapshot_field: item.snapshot_field,
      position: item.position,
      target_composite: item.target_composite,
      role_id: item.role.role_id,
    })),
    transformation_order: [...TRANSFORMATION_ORDER],
    named_fixture_fingerprint: namedFixtureFingerprint,
  };
  const definition = {
    ...definitionWithoutFingerprint,
    fingerprint: sha256(definitionWithoutFingerprint),
  };
  const boundaryRoles = recommendationBoundaries.map(({ boundary_id: boundaryId, composite }) => (
    generateBoundaryRole(`boundary-${boundaryId}`, composite, contract.implementation_snapshot.weights, boundaryAllocationOrder)
  ));
  const namedBoundaryIds = new Set(['named-ch16-impossible-timeline', 'named-ghost-posting']);
  const baseEntries = [
    ...boundaryRoles.map((role) => ({ role, metadata: { fixture_class: 'generated', value_class: 'boundary' } })),
    ...named.map((role) => ({
      role,
      metadata: { fixture_class: 'named', value_class: namedBoundaryIds.has(role.role_id) ? 'boundary' : 'interior' },
    })),
    ...generateGrid(contract),
  ].sort((left, right) => compareUtf8(left.role.role_id, right.role.role_id));
  const base = baseEntries.map(({ role }) => role);
  const baseMetadata = Object.fromEntries(baseEntries.map(({ role, metadata }) => [role.role_id, metadata]));
  const pairs = generateRelationPairs(named, contract);
  const counterexampleClassificationFingerprint = sha256({
    base: baseEntries.map(({ role, metadata }) => ({ role_id: role.role_id, ...metadata })),
    pairs: pairs.map(({ pair_id: pairId, fixture_class: fixtureClass, value_class: valueClass }) => ({
      pair_id: pairId,
      fixture_class: fixtureClass,
      value_class: valueClass,
    })),
  });
  definition.counterexample_classification_fingerprint = counterexampleClassificationFingerprint;
  definition.fingerprint = sha256({ ...definitionWithoutFingerprint, counterexample_classification_fingerprint: counterexampleClassificationFingerprint });
  return { base, base_metadata: baseMetadata, pairs, snapshot_classification: snapshotClassification, definition };
}
