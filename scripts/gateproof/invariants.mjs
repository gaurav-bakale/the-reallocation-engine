import { canonicalJson, validateContract } from './contract.mjs';

const TRACE_TOLERANCE = 0.0001;
const TRANSIENT_KEYS = new Set([
  'generated_at',
  'git',
  'git_commit',
  'git_metadata',
  'output_path',
  'run_id',
  'timestamp',
  'tracked_worktree_state',
  'when',
]);

function ruleNumber(ruleId) {
  return Number(ruleId.slice(1));
}

function stableSort(items) {
  return items.sort((left, right) => {
    const ruleDifference = ruleNumber(left.rule_id) - ruleNumber(right.rule_id);
    if (ruleDifference) return ruleDifference;
    return canonicalJson(left).localeCompare(canonicalJson(right));
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDecisionContent(value) {
  if (Array.isArray(value)) return value.map(normalizeDecisionContent);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value)
    .filter((key) => !TRANSIENT_KEYS.has(key) && !key.endsWith('_path'))
    .sort()
    .map((key) => [key, normalizeDecisionContent(value[key])]));
}

function observedRole(output, roleId) {
  if (!isPlainObject(output) || !Array.isArray(output.roles)) return null;
  return output.roles.find((role) => role?.role_id === roleId) ?? null;
}

function invoke(adapter, roles, profile = null) {
  try {
    return { output: adapter({ roles: structuredClone(roles), profile: structuredClone(profile) }), error_code: null };
  } catch (error) {
    return { output: null, error_code: typeof error?.code === 'string' ? error.code : 'UNSTABLE_ERROR' };
  }
}

function singleRoleResult(adapter, role) {
  const invocation = invoke(adapter, [role]);
  return { ...invocation, role: invocation.output ? observedRole(invocation.output, role.role_id) : null };
}

function caseId(pair) {
  const value = Array.isArray(pair.transformed) ? pair.transformed : [pair.transformed];
  return value.map((role) => role.role_id).join(',');
}

function record(observations, ruleId, id, status, detail = null) {
  observations.push({ rule_id: ruleId, case_id: id, status, ...(detail ? { detail } : {}) });
}

function violate(violations, ruleId, id, detail, observed = undefined) {
  violations.push({ rule_id: ruleId, case_id: id, detail, ...(observed === undefined ? {} : { observed }) });
}

function approximatelyEqual(left, right, tolerance = TRACE_TOLERANCE) {
  return typeof left === 'number' && Number.isFinite(left)
    && typeof right === 'number' && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance;
}

function sourceMap(trace) {
  if (!isPlainObject(trace) || !Array.isArray(trace.votes) || !Array.isArray(trace.gates)) return null;
  return Object.fromEntries([...trace.votes, ...trace.gates].map((term) => [term.factor, term.source]));
}

function comparableG6(scored) {
  if (!scored) return null;
  return {
    composite: scored.composite,
    machine_recommendation: scored.machine_recommendation,
    votes: scored.trace?.votes?.map(({ factor, value, weight, contribution }) => ({ factor, value, weight, contribution })),
    vote_sum: scored.trace?.vote_sum,
    gates: scored.trace?.gates?.map(({ factor, multiplier }) => ({ factor, multiplier })),
    gate_product: scored.trace?.gate_product,
  };
}

function evaluateG1(adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const result = singleRoleResult(adapter, pair.transformed);
    const held = result.error_code === null && result.role?.composite === 0 && result.role?.machine_recommendation === 'Skip';
    record(observations, 'G1', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G1', id, 'zero gate did not annihilate composite and machine recommendation', {
      error_code: result.error_code,
      composite: result.role?.composite ?? null,
      machine_recommendation: result.role?.machine_recommendation ?? null,
    });
  }
}

function evaluateG2(adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const result = singleRoleResult(adapter, pair.transformed);
    const held = result.error_code === null && result.role?.machine_recommendation === 'Skip';
    record(observations, 'G2', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G2', id, 'stronger vote rescued a contract-closed gate', {
      error_code: result.error_code,
      machine_recommendation: result.role?.machine_recommendation ?? null,
    });
  }
}

function evaluateG3(contract, adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const base = singleRoleResult(adapter, pair.base);
    const transformed = singleRoleResult(adapter, pair.transformed);
    const numericHeld = base.error_code === null && transformed.error_code === null
      && typeof base.role?.composite === 'number' && typeof transformed.role?.composite === 'number'
      && transformed.role.composite <= base.role.composite + TRACE_TOLERANCE;
    const baseOrder = contract.recommendation_order[base.role?.machine_recommendation];
    const transformedOrder = contract.recommendation_order[transformed.role?.machine_recommendation];
    const recommendationHeld = Number.isInteger(baseOrder) && Number.isInteger(transformedOrder) && transformedOrder <= baseOrder;
    const held = numericHeld && recommendationHeld;
    record(observations, 'G3', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G3', id, 'lower gate improved composite or ordered machine recommendation', {
      base: { error_code: base.error_code, composite: base.role?.composite ?? null, machine_recommendation: base.role?.machine_recommendation ?? null },
      transformed: { error_code: transformed.error_code, composite: transformed.role?.composite ?? null, machine_recommendation: transformed.role?.machine_recommendation ?? null },
    });
  }
}

function evaluateG4(adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const base = singleRoleResult(adapter, pair.base);
    const transformed = singleRoleResult(adapter, pair.transformed);
    const held = base.error_code === null && transformed.error_code === null
      && approximatelyEqual(base.role?.composite, transformed.role?.composite);
    record(observations, 'G4', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G4', id, 'swapping gate values changed numeric composite', {
      base_composite: base.role?.composite ?? null,
      transformed_composite: transformed.role?.composite ?? null,
    });
  }
}

function evaluateG5(adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const base = invoke(adapter, pair.base);
    const transformed = invoke(adapter, pair.transformed);
    let held = base.error_code === null && transformed.error_code === null
      && Array.isArray(base.output?.roles) && Array.isArray(transformed.output?.roles);
    if (held) {
      const baseById = new Map(base.output.roles.map((role) => [role.role_id, normalizeDecisionContent(role)]));
      const transformedById = new Map(transformed.output.roles.map((role) => [role.role_id, normalizeDecisionContent(role)]));
      held = baseById.size === transformedById.size && [...baseById].every(([roleId, role]) => (
        transformedById.has(roleId) && canonicalJson(role) === canonicalJson(transformedById.get(roleId))
      ));
    }
    record(observations, 'G5', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G5', id, 'batch permutation changed normalized role decision content', {
      base_error_code: base.error_code,
      transformed_error_code: transformed.error_code,
    });
  }
}

function changedInputSource(base, transformed) {
  return ['sponsorship', 'fit', 'role_quality', 'liveness', 'timeline'].find((factor) => base[factor].source !== transformed[factor].source);
}

function evaluateG6(adapter, pairs, observations, violations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const base = singleRoleResult(adapter, pair.base);
    const transformed = singleRoleResult(adapter, pair.transformed);
    const changedFactor = changedInputSource(pair.base, pair.transformed);
    const baseSources = sourceMap(base.role?.trace);
    const transformedSources = sourceMap(transformed.role?.trace);
    let held = base.error_code === null && transformed.error_code === null
      && canonicalJson(comparableG6(base.role)) === canonicalJson(comparableG6(transformed.role))
      && baseSources !== null && transformedSources !== null
      && baseSources[changedFactor] === pair.base[changedFactor].source
      && transformedSources[changedFactor] === pair.transformed[changedFactor].source;
    if (held) {
      held = Object.keys(baseSources).every((factor) => factor === changedFactor || baseSources[factor] === transformedSources[factor]);
    }
    record(observations, 'G6', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G6', id, 'source-only transform changed arithmetic/decision or failed trace propagation', { changed_factor: changedFactor });
  }
}

function evaluateG7(adapter, pairs, observations, violations, validationObservations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const blankReason = typeof pair.transformed.override?.reason === 'string' && !pair.transformed.override.reason.trim();
    if (blankReason) {
      const transformed = singleRoleResult(adapter, pair.transformed);
      const held = transformed.error_code === 'INVALID_INPUT' && transformed.role === null;
      validationObservations.push({ rule_id: 'G7', case_id: id, validation_class: 'blank-override-reason', error_code: transformed.error_code });
      record(observations, 'G7', id, held ? 'held' : 'violated');
      if (!held) violate(violations, 'G7', id, 'blank override reason was not rejected with INVALID_INPUT', { error_code: transformed.error_code });
      continue;
    }
    const base = singleRoleResult(adapter, pair.base);
    const transformed = singleRoleResult(adapter, pair.transformed);
    const held = base.error_code === null && transformed.error_code === null
      && base.role?.composite === transformed.role?.composite
      && base.role?.machine_recommendation === transformed.role?.machine_recommendation
      && base.role?.reason === transformed.role?.reason
      && canonicalJson(base.role?.trace) === canonicalJson(transformed.role?.trace);
    record(observations, 'G7', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G7', id, 'override altered machine-owned composite, recommendation, reason, or trace');
  }
}

function validationClass(roleId) {
  return roleId.split('-').slice(2).join('-');
}

function requiredGate(roleId) {
  return roleId.split('-')[1];
}

function evaluateG8(adapter, pairs, observations, violations, validationObservations) {
  for (const pair of pairs) {
    const id = caseId(pair);
    const transformed = singleRoleResult(adapter, pair.transformed);
    const observed = {
      rule_id: 'G8',
      case_id: id,
      validation_class: validationClass(pair.transformed.role_id),
      required_gate: requiredGate(pair.transformed.role_id),
      error_code: transformed.error_code,
    };
    validationObservations.push(observed);
    const held = transformed.error_code === 'INVALID_INPUT' && transformed.role === null;
    record(observations, 'G8', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G8', id, 'invalid required gate produced output or an unstable error code', { error_code: transformed.error_code });
  }
}

function traceIssues(scored, contract) {
  const issues = [];
  const trace = scored?.trace;
  if (!isPlainObject(trace) || !Array.isArray(trace.votes) || !Array.isArray(trace.gates)) return ['trace must contain vote and gate arrays'];
  const allowedSources = new Set(contract.allowed_sources);
  let voteSum = 0;
  for (const vote of trace.votes) {
    const contribution = vote?.value * vote?.weight;
    if (!approximatelyEqual(vote?.contribution, contribution)) issues.push(`vote contribution mismatch: ${vote?.factor ?? '<missing>'}`);
    if (!allowedSources.has(vote?.source)) issues.push(`vote source not allowed: ${vote?.factor ?? '<missing>'}`);
    voteSum += contribution;
  }
  if (!approximatelyEqual(trace.vote_sum, voteSum)) issues.push('vote_sum mismatch');
  let gateProduct = 1;
  const expectedGateFactors = Object.keys(contract.required_gates).sort();
  const observedGateFactors = trace.gates.map((gate) => gate?.factor).sort();
  if (canonicalJson(observedGateFactors) !== canonicalJson(expectedGateFactors)) issues.push('required gate trace factors mismatch');
  for (const gate of trace.gates) {
    if (typeof gate?.multiplier !== 'number' || !Number.isFinite(gate.multiplier)) issues.push(`gate multiplier invalid: ${gate?.factor ?? '<missing>'}`);
    else gateProduct *= gate.multiplier;
    if (!allowedSources.has(gate?.source)) issues.push(`gate source not allowed: ${gate?.factor ?? '<missing>'}`);
  }
  if (!approximatelyEqual(trace.gate_product, gateProduct)) issues.push('gate_product mismatch');
  if (!approximatelyEqual(scored?.composite, voteSum * gateProduct)) issues.push('composite mismatch');
  return issues;
}

function evaluateG9(contract, adapter, baseCases, observations, violations) {
  const invocation = invoke(adapter, baseCases);
  for (const role of baseCases) {
    const scored = invocation.output ? observedRole(invocation.output, role.role_id) : null;
    const issues = invocation.error_code === null ? traceIssues(scored, contract) : [`adapter error: ${invocation.error_code}`];
    const held = issues.length === 0;
    record(observations, 'G9', role.role_id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G9', role.role_id, 'emitted trace did not independently reconcile', issues);
  }
}

function evaluateG10(adapter, baseCases, observations, violations) {
  const first = invoke(adapter, baseCases);
  const second = invoke(adapter, baseCases);
  const held = first.error_code === null && second.error_code === null
    && canonicalJson(normalizeDecisionContent(first.output)) === canonicalJson(normalizeDecisionContent(second.output));
  record(observations, 'G10', 'identical-domain-replay', held ? 'held' : 'violated');
  if (!held) violate(violations, 'G10', 'identical-domain-replay', 'normalized decision content changed between identical invocations', {
    first_error_code: first.error_code,
    second_error_code: second.error_code,
  });
}

/** Evaluate a scorer adapter solely through its public input/output contract. */
export function evaluateAdapter({ contract, adapter, cases }) {
  validateContract(contract);
  if (typeof adapter !== 'function') throw new TypeError('adapter must be a function');
  if (!isPlainObject(cases) || !Array.isArray(cases.base) || cases.base.length === 0 || !Array.isArray(cases.pairs)) {
    throw new TypeError('cases must contain a non-empty base array and a pairs array');
  }
  const declaredRuleIds = new Set(contract.rules.map((rule) => rule.id));
  const pairsFor = (ruleId) => cases.pairs.filter((pair) => pair.relation_id === ruleId);
  const observations = [];
  const violations = [];
  const validationObservations = [];

  if (declaredRuleIds.has('G1')) evaluateG1(adapter, pairsFor('G1'), observations, violations);
  if (declaredRuleIds.has('G2')) evaluateG2(adapter, pairsFor('G2'), observations, violations);
  if (declaredRuleIds.has('G3')) evaluateG3(contract, adapter, pairsFor('G3'), observations, violations);
  if (declaredRuleIds.has('G4')) evaluateG4(adapter, pairsFor('G4'), observations, violations);
  if (declaredRuleIds.has('G5')) evaluateG5(adapter, pairsFor('G5'), observations, violations);
  if (declaredRuleIds.has('G6')) evaluateG6(adapter, pairsFor('G6'), observations, violations);
  if (declaredRuleIds.has('G7')) evaluateG7(adapter, pairsFor('G7'), observations, violations, validationObservations);
  if (declaredRuleIds.has('G8')) evaluateG8(adapter, pairsFor('G8'), observations, violations, validationObservations);
  if (declaredRuleIds.has('G9')) evaluateG9(contract, adapter, cases.base, observations, violations);
  if (declaredRuleIds.has('G10')) evaluateG10(adapter, cases.base, observations, violations);

  return {
    adapter_id: adapter.adapter_id || adapter.name || 'anonymous-adapter',
    observations: stableSort(observations),
    violations: stableSort(violations),
    validation_observations: stableSort(validationObservations),
  };
}
