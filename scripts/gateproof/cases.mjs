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

function generateBoundaryRole(boundaryId, targetComposite, weights, allocationOrder) {
  const role = roleTemplate(`boundary-${boundaryId}`);
  let remaining = targetComposite;
  for (const factor of allocationOrder) role[factor].p = 0;
  for (const factor of allocationOrder) {
    const weight = weights[factor];
    if (weight <= 0 || remaining <= Number.EPSILON) continue;
    const value = Math.min(1, remaining / weight);
    role[factor].p = value;
    remaining -= value * weight;
  }
  if (Math.abs(remaining) > 1e-12) throw new TypeError(`cannot generate recommendation boundary: ${boundaryId}`);
  return role;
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
    for (const lower of REPRESENTATIVE_VALUES.gates.filter((value) => value < 1)) {
      const transformed = clone(healthy);
      transformed[gate].factor = lower;
      addPair(pairs, 'G3', `${gate}-lowered:${lower}`, healthy, transformed, 'named',
        lower === 0 || lower === contract.implementation_snapshot.gate_zero ? 'boundary' : 'interior');
    }
  }

  const unswapped = clone(healthy);
  unswapped.liveness.factor = 0.5;
  unswapped.timeline.factor = 1;
  const swapped = clone(unswapped);
  [swapped.liveness.factor, swapped.timeline.factor] = [unswapped.timeline.factor, unswapped.liveness.factor];
  addPair(pairs, 'G4', 'gate-swap', unswapped, swapped, 'named', 'boundary');

  const batch = named.map((role) => clone(role));
  addPair(pairs, 'G5', 'reverse-named-batch', batch, [...batch].reverse(), 'named', 'interior');

  const alternateSource = Object.fromEntries(
    contract.allowed_sources.map((source, index, sources) => [source, sources[(index + 1) % sources.length]]),
  );
  for (const factor of ['sponsorship', 'fit', 'role_quality', 'liveness', 'timeline']) {
    const transformed = clone(healthy);
    transformed[factor].source = alternateSource[transformed[factor].source];
    addPair(pairs, 'G6', `${factor}-source-change`, healthy, transformed, 'named', 'interior');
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
  const definitionWithoutFingerprint = {
    fixture_domain: contract.fixture_domain,
    representative_values: clone(REPRESENTATIVE_VALUES),
    recommendation_boundaries: recommendationBoundaries,
    boundary_allocation_order: boundaryAllocationOrder,
    transformation_order: [...TRANSFORMATION_ORDER],
    named_fixture_fingerprint: namedFixtureFingerprint,
  };
  const definition = {
    ...definitionWithoutFingerprint,
    fingerprint: sha256(definitionWithoutFingerprint),
  };
  const boundaryRoles = recommendationBoundaries.map(({ boundary_id: boundaryId, composite }) => (
    generateBoundaryRole(boundaryId, composite, contract.implementation_snapshot.weights, boundaryAllocationOrder)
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
  return { base, base_metadata: baseMetadata, pairs, definition };
}
