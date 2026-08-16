import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256, validateContract } from './contract.mjs';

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
    relation_id: pair.relation_id,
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

function addPair(pairs, relationId, base, transformed) {
  pairs.push({ relation_id: relationId, base: clone(base), transformed: clone(transformed) });
}

/** Read fictional reviewer-readable cases without applying scorer defaults. */
export function loadNamedCases(filePath) {
  const resolved = path.resolve(filePath);
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length === 0) throw new TypeError('named cases must be a non-empty array');
  const roles = parsed.map((role) => clone(role)).sort((left, right) => left.role_id.localeCompare(right.role_id));
  const identifiers = new Set();
  for (const role of roles) {
    if (role == null || typeof role !== 'object' || Array.isArray(role)) throw new TypeError('named case must be an object');
    if (typeof role.role_id !== 'string' || !role.role_id.trim()) throw new TypeError('named case role_id must be nonblank');
    if (identifiers.has(role.role_id)) throw new TypeError(`duplicate named case role_id: ${role.role_id}`);
    identifiers.add(role.role_id);
  }
  return roles;
}

function generateGrid() {
  const roles = [];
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
            roles.push(role);
          }
        }
      }
    }
  }
  return roles;
}

function generateRelationPairs(named, contract) {
  const pairs = [];
  const healthy = clone(named.find((role) => role.role_id === 'named-ch11-proven-sponsor'));
  delete healthy.override;

  for (const gate of ['liveness', 'timeline']) {
    const transformed = clone(healthy);
    transformed[gate].factor = 0;
    addPair(pairs, 'G1', healthy, transformed);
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
        addPair(pairs, 'G2', closed, transformed);
      }
    }
  }

  for (const gate of ['liveness', 'timeline']) {
    for (const lower of REPRESENTATIVE_VALUES.gates.filter((value) => value < 1)) {
      const transformed = clone(healthy);
      transformed[gate].factor = lower;
      addPair(pairs, 'G3', healthy, transformed);
    }
  }

  const unswapped = clone(healthy);
  unswapped.liveness.factor = 0.5;
  unswapped.timeline.factor = 1;
  const swapped = clone(unswapped);
  [swapped.liveness.factor, swapped.timeline.factor] = [unswapped.timeline.factor, unswapped.liveness.factor];
  addPair(pairs, 'G4', unswapped, swapped);

  const batch = named.map((role) => clone(role));
  addPair(pairs, 'G5', batch, [...batch].reverse());

  const alternateSource = Object.fromEntries(
    contract.allowed_sources.map((source, index, sources) => [source, sources[(index + 1) % sources.length]]),
  );
  for (const factor of ['sponsorship', 'fit', 'role_quality', 'liveness', 'timeline']) {
    const transformed = clone(healthy);
    transformed[factor].source = alternateSource[transformed[factor].source];
    addPair(pairs, 'G6', healthy, transformed);
  }

  const noOverride = clone(named.find((role) => role.role_id === 'named-documented-override'));
  const documentedOverride = clone(noOverride);
  delete noOverride.override;
  addPair(pairs, 'G7', noOverride, documentedOverride);
  const closedWithoutOverride = clone(named.find((role) => role.role_id === 'named-ghost-posting'));
  const closedWithOverride = clone(closedWithoutOverride);
  closedWithOverride.override = { decision: 'Apply', reason: 'A fictional reviewer recorded private counterevidence.' };
  addPair(pairs, 'G7', closedWithoutOverride, closedWithOverride);
  const blankReason = clone(healthy);
  blankReason.override = { decision: 'Apply', reason: '   ' };
  addPair(pairs, 'G7', healthy, blankReason);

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
      addPair(pairs, 'G8', healthy, transformed);
    }
  }

  return pairs.sort((left, right) => (
    left.relation_id.localeCompare(right.relation_id, undefined, { numeric: true })
    || pairSortKey(left).localeCompare(pairSortKey(right))
  ));
}

/** Build the finite, deterministic GateProof v1 role and relation domain. */
export function generateCases(contract) {
  validateContract(contract);
  const named = loadNamedCases(DEFAULT_NAMED_CASES);
  const namedFixtureFingerprint = sha256(named);
  const definitionWithoutFingerprint = {
    fixture_domain: contract.fixture_domain,
    representative_values: clone(REPRESENTATIVE_VALUES),
    transformation_order: [...TRANSFORMATION_ORDER],
    named_fixture_fingerprint: namedFixtureFingerprint,
  };
  const definition = {
    ...definitionWithoutFingerprint,
    fingerprint: sha256(definitionWithoutFingerprint),
  };
  const base = [...named, ...generateGrid()].sort((left, right) => left.role_id.localeCompare(right.role_id));
  return { base, pairs: generateRelationPairs(named, contract), definition };
}
