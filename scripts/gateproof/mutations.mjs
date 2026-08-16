import { evaluateAdapter } from './invariants.mjs';
import { compareUtf8, loadContract, validateContract } from './contract.mjs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (Array.isArray(value)) value.forEach(deepFreeze);
  else if (isPlainObject(value)) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

let defaultMutationContract;

function getDefaultMutationContract() {
  if (defaultMutationContract === undefined) {
    defaultMutationContract = deepFreeze(structuredClone(
      loadContract('recipes/contracts/role-scorer-gates.v1.json'),
    ));
  }
  return defaultMutationContract;
}

function harnessError(reason, context = {}) {
  const error = new Error(`mutation challenge harness error: ${reason}`);
  error.name = 'MutationHarnessError';
  error.code = 'MUTATION_HARNESS_ERROR';
  error.reason = reason;
  Object.assign(error, context);
  return error;
}

function witnessIds(ruleId, cases) {
  if (/^G[1-8]$/.test(ruleId)) {
    return cases.pairs
      .filter((pair) => pair?.relation_id === ruleId && typeof pair?.pair_id === 'string' && pair.pair_id.trim())
      .map((pair) => pair.pair_id);
  }
  if (ruleId === 'G9') return cases.base.map((role) => `G9:${role.role_id}`);
  if (ruleId === 'G10') return ['G10:identical-domain-replay'];
  return [];
}

function preflightWitnesses(contract, cases, mutations) {
  if (!isPlainObject(cases) || !Array.isArray(cases.base) || cases.base.length === 0 || !Array.isArray(cases.pairs)) {
    throw harnessError('INVALID_CHALLENGE_CASES');
  }
  const declaredRules = new Set(contract.rules.map((rule) => rule.id));
  const witnesses = new Map();
  for (const ruleId of declaredRules) {
    const identifiers = witnessIds(ruleId, cases);
    if (identifiers.length === 0 || new Set(identifiers).size !== identifiers.length) {
      throw harnessError('MISSING_TARGET_WITNESS', { rule_id: ruleId });
    }
    witnesses.set(ruleId, new Set(identifiers));
  }
  for (const pair of cases.pairs) {
    if (!['named', 'generated'].includes(pair.fixture_class)
      || !['boundary', 'interior'].includes(pair.value_class)) {
      throw harnessError('INVALID_COUNTEREXAMPLE_METADATA', { case_id: pair.pair_id ?? null });
    }
  }
  for (const declaredMutation of mutations) {
    for (const ruleId of declaredMutation.targeted_rules) {
      if (!declaredRules.has(ruleId)) {
        throw harnessError('UNKNOWN_TARGET_RULE', { mutation_id: declaredMutation.id, rule_id: ruleId });
      }
    }
  }
  return witnesses;
}

function validateMutationDeclarations(mutations) {
  const identifiers = new Set();
  for (const declaredMutation of mutations) {
    const valid = isPlainObject(declaredMutation)
      && typeof declaredMutation.id === 'string'
      && declaredMutation.id.trim()
      && typeof declaredMutation.adapter === 'function'
      && Array.isArray(declaredMutation.targeted_rules)
      && declaredMutation.targeted_rules.length > 0
      && declaredMutation.targeted_rules.every((ruleId) => typeof ruleId === 'string' && ruleId.trim());
    if (!valid || identifiers.has(declaredMutation?.id)) {
      throw harnessError('INVALID_MUTATION_DECLARATION', { mutation_id: declaredMutation?.id ?? null });
    }
    identifiers.add(declaredMutation.id);
  }
}

function hasErrorCode(value, accepted) {
  if (Array.isArray(value)) return value.some((item) => hasErrorCode(item, accepted));
  if (!isPlainObject(value)) return false;
  return Object.entries(value).some(([key, item]) => (
    (key === 'error_code' && accepted(item)) || hasErrorCode(item, accepted)
  ));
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

function gateAsVoteAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function livenessIgnoredAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function timelineIgnoredAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function missingIsHealthyAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function invalidValueClampedAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function overrideRewritesMachineAdapter({ roles }, contract = getDefaultMutationContract()) {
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

function provenanceDroppedAdapter({ roles }, contract = getDefaultMutationContract()) {
  return {
    roles: roles.map((role) => {
      const terms = acceptedTerms(role, contract);
      const gateProduct = multipliedGates(terms);
      const composite = voteSum(terms) * gateProduct;
      const output = scoredRole(role, terms, composite, recommendation(composite, terms.gates, contract), gateProduct);
      output.trace.votes = output.trace.votes.map((vote) => ({ ...vote, source: '<dropped>' }));
      output.trace.gates = output.trace.gates.map((gate) => ({ ...gate, source: '<dropped>' }));
      return output;
    }),
  };
}
provenanceDroppedAdapter.adapter_id = 'provenance-dropped';

function mutation(id, adapter, targetedRules) {
  return Object.freeze({ id, adapter, targeted_rules: Object.freeze([...targetedRules]) });
}

const MUTATION_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'gate-as-vote', adapter: gateAsVoteAdapter, targeted_rules: Object.freeze(['G1']) }),
  Object.freeze({ id: 'liveness-ignored', adapter: livenessIgnoredAdapter, targeted_rules: Object.freeze(['G1']) }),
  Object.freeze({ id: 'timeline-ignored', adapter: timelineIgnoredAdapter, targeted_rules: Object.freeze(['G1']) }),
  Object.freeze({ id: 'missing-is-healthy', adapter: missingIsHealthyAdapter, targeted_rules: Object.freeze(['G8']) }),
  Object.freeze({ id: 'invalid-value-clamped', adapter: invalidValueClampedAdapter, targeted_rules: Object.freeze(['G8']) }),
  Object.freeze({ id: 'override-rewrites-machine', adapter: overrideRewritesMachineAdapter, targeted_rules: Object.freeze(['G7']) }),
  Object.freeze({ id: 'provenance-dropped', adapter: provenanceDroppedAdapter, targeted_rules: Object.freeze(['G6']) }),
]);

function bindMutationContract(definition, contract) {
  const adapter = (input) => definition.adapter(input, contract);
  adapter.adapter_id = definition.id;
  return mutation(definition.id, adapter, definition.targeted_rules);
}

/** Build isolated mutation adapters bound to an already validated run contract. */
export function createMutations(contract) {
  validateContract(contract);
  const frozenContract = deepFreeze(structuredClone(contract));
  return Object.freeze(MUTATION_DEFINITIONS.map((definition) => bindMutationContract(definition, frozenContract)));
}

export const MUTATIONS = Object.freeze(MUTATION_DEFINITIONS.map((definition) => (
  mutation(definition.id, definition.adapter, definition.targeted_rules)
)));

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
    || compareUtf8(left.role_id ?? '', right.role_id ?? '')
    || compareUtf8(left.mutation_id ?? '', right.mutation_id ?? '')
    || compareUtf8(left.case_id ?? '', right.case_id ?? '')
  ))[0];
}

/** Run declared faulty adapters against the same black-box invariant evaluator. */
export function runMutationChallenge({ contract, cases, mutations = MUTATIONS }) {
  if (!Array.isArray(mutations) || mutations.length === 0) throw new TypeError('mutations must be a non-empty array');
  validateMutationDeclarations(mutations);
  const witnesses = preflightWitnesses(contract, cases, mutations);
  return mutations.map((declaredMutation) => {
    let evaluation;
    try {
      evaluation = evaluateAdapter({ contract, cases, adapter: declaredMutation.adapter });
    } catch (error) {
      throw harnessError('EVALUATOR_INTERNAL_ERROR', {
        mutation_id: declaredMutation.id,
        evaluator_error_code: typeof error?.code === 'string' ? error.code : 'UNSTABLE_ERROR',
        evaluator_error_name: typeof error?.name === 'string' ? error.name : 'Error',
      });
    }
    if (evaluation.validation_observations.some((observation) => observation.rule_id === 'ADAPTER_OUTPUT')) {
      const details = [...new Set(evaluation.validation_observations
        .filter((observation) => observation.rule_id === 'ADAPTER_OUTPUT')
        .map((observation) => observation.validation_class))].sort();
      throw harnessError('INVALID_ADAPTER_OUTPUT', { mutation_id: declaredMutation.id, details });
    }
    if (hasErrorCode(evaluation.violations, (code) => code === 'UNSTABLE_ERROR' || code === 'INVALID_ADAPTER_OUTPUT')) {
      throw harnessError('UNSTABLE_ADAPTER_ERROR', { mutation_id: declaredMutation.id });
    }
    if (evaluation.adapter_errors.length > 0) {
      const reason = evaluation.adapter_errors.some((error) => error.error_code === 'INVALID_ADAPTER_OUTPUT')
        ? 'INVALID_ADAPTER_OUTPUT'
        : 'UNSTABLE_ADAPTER_ERROR';
      throw harnessError(reason, { mutation_id: declaredMutation.id });
    }
    const violations = evaluation.violations.map((violation) => ({ ...violation, mutation_id: declaredMutation.id }));
    const targeted = new Set(declaredMutation.targeted_rules);
    const targetedViolations = violations.filter((violation) => (
      targeted.has(violation.rule_id)
      && witnesses.get(violation.rule_id)?.has(violation.case_id)
      && !hasErrorCode(violation, (code) => code !== null)
    ));
    return {
      mutation_id: declaredMutation.id,
      state: targetedViolations.length > 0 ? 'killed' : 'survived',
      targeted_rules: [...declaredMutation.targeted_rules],
      violations,
      counterexample: selectCanonicalCounterexample(targetedViolations),
    };
  });
}
