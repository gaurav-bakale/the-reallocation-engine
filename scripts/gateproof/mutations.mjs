import { evaluateAdapter } from './invariants.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidInput(message) {
  const error = new TypeError(message);
  error.code = 'INVALID_INPUT';
  return error;
}

function acceptedTerms(role, contract, { missingHealthy = false, clampInvalid = false } = {}) {
  if (!isPlainObject(role) || typeof role.role_id !== 'string' || !role.role_id.trim()) {
    throw invalidInput('role must have a nonblank role_id');
  }
  const votes = Object.keys(contract.implementation_snapshot.weights).map((factor) => {
    const evidence = role[factor];
    if (!isPlainObject(evidence) || typeof evidence.p !== 'number' || !Number.isFinite(evidence.p)
      || evidence.p < 0 || evidence.p > 1 || !contract.allowed_sources.includes(evidence.source)) {
      throw invalidInput(`invalid vote evidence: ${factor}`);
    }
    const weight = contract.implementation_snapshot.weights[factor];
    return {
      factor,
      value: evidence.p,
      weight,
      contribution: Number((evidence.p * weight).toFixed(4)),
      source: evidence.source,
    };
  });
  const gates = Object.keys(contract.required_gates).map((factor) => {
    let evidence = role[factor];
    if (evidence === undefined && missingHealthy) {
      evidence = { factor: 1, source: factor === 'timeline' ? 'your-input' : 'record' };
    }
    if (!isPlainObject(evidence) || !contract.allowed_sources.includes(evidence.source)) {
      throw invalidInput(`invalid gate evidence: ${factor}`);
    }
    let multiplier = evidence.factor;
    if (clampInvalid && typeof multiplier === 'number' && !Number.isNaN(multiplier)) {
      multiplier = Math.min(contract.required_gates[factor].max, Math.max(contract.required_gates[factor].min, multiplier));
    }
    if (typeof multiplier !== 'number' || !Number.isFinite(multiplier)
      || multiplier < contract.required_gates[factor].min || multiplier > contract.required_gates[factor].max) {
      throw invalidInput(`invalid gate factor: ${factor}`);
    }
    return { factor, multiplier, source: evidence.source };
  });
  if (role.override != null) {
    if (!isPlainObject(role.override)
      || typeof role.override.decision !== 'string'
      || !Object.hasOwn(contract.recommendation_order, role.override.decision)
      || typeof role.override.reason !== 'string'
      || !role.override.reason.trim()) {
      throw invalidInput('invalid override');
    }
  }
  return { votes, gates };
}

function voteSum(terms) {
  return terms.votes.reduce((sum, vote) => sum + vote.value * vote.weight, 0);
}

function multipliedGates(terms) {
  return terms.gates.reduce((product, gate) => product * gate.multiplier, 1);
}

function recommendation(composite, gates, contract) {
  if (gates.some((gate) => gate.multiplier <= contract.implementation_snapshot.gate_zero)) return 'Skip';
  if (composite >= contract.implementation_snapshot.apply_threshold) return 'Apply';
  if (composite >= contract.implementation_snapshot.consider_floor) return 'Consider';
  return 'Skip';
}

function scoredRole(role, terms, composite, machineRecommendation, traceGateProduct, overrides = {}) {
  const override = role.override ? structuredClone(role.override) : null;
  return {
    role_id: role.role_id,
    company: role.company ?? null,
    title: role.title ?? null,
    composite: Number(composite.toFixed(4)),
    recommendation: override ? override.decision : machineRecommendation,
    machine_recommendation: machineRecommendation,
    reason: `isolated mutation decision: ${machineRecommendation}`,
    override,
    trace: {
      votes: structuredClone(terms.votes),
      vote_sum: Number(voteSum(terms).toFixed(4)),
      gates: structuredClone(terms.gates),
      gate_product: Number(traceGateProduct.toFixed(4)),
      arithmetic: 'isolated faulty adapter trace',
    },
    ...overrides,
  };
}

function gateAsVoteAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const additiveGateValue = terms.gates.reduce((sum, gate) => sum + gate.multiplier, 0);
      const composite = (voteSum(terms) + additiveGateValue) / (terms.gates.length + 1);
      const machineRecommendation = recommendation(composite, [], contract);
      return scoredRole(role, terms, composite, machineRecommendation, additiveGateValue);
    }),
  };
}
gateAsVoteAdapter.adapter_id = 'gate-as-vote';

function livenessIgnoredAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const decisionGates = terms.gates.filter((gate) => gate.factor !== 'liveness');
      const gateProduct = multipliedGates({ ...terms, gates: decisionGates });
      const composite = voteSum(terms) * gateProduct;
      return scoredRole(role, terms, composite, recommendation(composite, decisionGates, contract), gateProduct);
    }),
  };
}
livenessIgnoredAdapter.adapter_id = 'liveness-ignored';

function timelineIgnoredAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const decisionGates = terms.gates.filter((gate) => gate.factor !== 'timeline');
      const gateProduct = multipliedGates({ ...terms, gates: decisionGates });
      const composite = voteSum(terms) * gateProduct;
      return scoredRole(role, terms, composite, recommendation(composite, decisionGates, contract), gateProduct);
    }),
  };
}
timelineIgnoredAdapter.adapter_id = 'timeline-ignored';

function missingIsHealthyAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract, { missingHealthy: true });
      const gateProduct = multipliedGates(terms);
      const composite = voteSum(terms) * gateProduct;
      return scoredRole(role, terms, composite, recommendation(composite, terms.gates, contract), gateProduct);
    }),
  };
}
missingIsHealthyAdapter.adapter_id = 'missing-is-healthy';

function invalidValueClampedAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract, { clampInvalid: true });
      const gateProduct = multipliedGates(terms);
      const composite = voteSum(terms) * gateProduct;
      return scoredRole(role, terms, composite, recommendation(composite, terms.gates, contract), gateProduct);
    }),
  };
}
invalidValueClampedAdapter.adapter_id = 'invalid-value-clamped';

function overrideRewritesMachineAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const gateProduct = multipliedGates(terms);
      const composite = voteSum(terms) * gateProduct;
      const independentRecommendation = recommendation(composite, terms.gates, contract);
      const machineRecommendation = role.override ? role.override.decision : independentRecommendation;
      const output = scoredRole(role, terms, composite, machineRecommendation, gateProduct);
      if (role.override) output.reason = role.override.reason;
      return output;
    }),
  };
}
overrideRewritesMachineAdapter.adapter_id = 'override-rewrites-machine';

function provenanceDroppedAdapter({ roles, contract }) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const gateProduct = multipliedGates(terms);
      const composite = voteSum(terms) * gateProduct;
      const output = scoredRole(role, terms, composite, recommendation(composite, terms.gates, contract), gateProduct);
      output.trace.votes = output.trace.votes.map(({ source: _source, ...vote }) => vote);
      output.trace.gates = output.trace.gates.map(({ source: _source, ...gate }) => gate);
      return output;
    }),
  };
}
provenanceDroppedAdapter.adapter_id = 'provenance-dropped';

function mutation(id, adapter, targetedRules) {
  return Object.freeze({ id, adapter, targeted_rules: Object.freeze([...targetedRules]) });
}

export const MUTATIONS = Object.freeze([
  mutation('gate-as-vote', gateAsVoteAdapter, ['G1']),
  mutation('liveness-ignored', livenessIgnoredAdapter, ['G1']),
  mutation('timeline-ignored', timelineIgnoredAdapter, ['G1']),
  mutation('missing-is-healthy', missingIsHealthyAdapter, ['G8']),
  mutation('invalid-value-clamped', invalidValueClampedAdapter, ['G8']),
  mutation('override-rewrites-machine', overrideRewritesMachineAdapter, ['G7']),
  mutation('provenance-dropped', provenanceDroppedAdapter, ['G6']),
]);

/** Select a stable representative within the finite declared GateProof domain. */
export function selectCanonicalCounterexample(violations) {
  if (!Array.isArray(violations)) throw new TypeError('violations must be an array');
  if (violations.length === 0) return null;
  const fixtureRank = { named: 0, generated: 1 };
  const valueRank = { boundary: 0, interior: 1 };
  return [...violations].sort((left, right) => (
    (left.changed_field_count ?? Number.MAX_SAFE_INTEGER) - (right.changed_field_count ?? Number.MAX_SAFE_INTEGER)
    || (fixtureRank[left.fixture_class] ?? Number.MAX_SAFE_INTEGER) - (fixtureRank[right.fixture_class] ?? Number.MAX_SAFE_INTEGER)
    || (valueRank[left.value_class] ?? Number.MAX_SAFE_INTEGER) - (valueRank[right.value_class] ?? Number.MAX_SAFE_INTEGER)
    || String(left.role_id ?? '').localeCompare(String(right.role_id ?? ''))
    || String(left.mutation_id ?? '').localeCompare(String(right.mutation_id ?? ''))
    || String(left.case_id ?? '').localeCompare(String(right.case_id ?? ''))
  ))[0];
}

/** Run declared faulty adapters against the same black-box invariant evaluator. */
export function runMutationChallenge({ contract, cases, mutations = MUTATIONS }) {
  if (!Array.isArray(mutations) || mutations.length === 0) throw new TypeError('mutations must be a non-empty array');
  return mutations.map((declaredMutation) => {
    if (!isPlainObject(declaredMutation) || typeof declaredMutation.id !== 'string' || !declaredMutation.id.trim()
      || typeof declaredMutation.adapter !== 'function'
      || !Array.isArray(declaredMutation.targeted_rules) || declaredMutation.targeted_rules.length === 0) {
      throw new TypeError('each mutation must declare id, adapter, and targeted_rules');
    }
    const adapter = ({ roles, profile }) => declaredMutation.adapter({ roles, profile, contract });
    adapter.adapter_id = declaredMutation.id;
    const evaluation = evaluateAdapter({ contract, cases, adapter });
    const violations = evaluation.violations.map((violation) => ({ ...violation, mutation_id: declaredMutation.id }));
    const targeted = new Set(declaredMutation.targeted_rules);
    const targetedViolations = violations.filter((violation) => targeted.has(violation.rule_id));
    return {
      mutation_id: declaredMutation.id,
      state: targetedViolations.length > 0 ? 'killed' : 'survived',
      targeted_rules: [...declaredMutation.targeted_rules],
      violations,
      counterexample: selectCanonicalCounterexample(targetedViolations),
    };
  });
}
