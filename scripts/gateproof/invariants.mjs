import { canonicalJson, compareUtf8, validateContract } from './contract.mjs';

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
  const match = /^G(\d+)$/.exec(ruleId);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function stableSort(items) {
  return items.sort((left, right) => {
    const ruleDifference = ruleNumber(left.rule_id) - ruleNumber(right.rule_id);
    if (ruleDifference) return ruleDifference;
    return compareUtf8(canonicalJson(left), canonicalJson(right));
  });
}

function changedFields(left, right, prefix = '') {
  if (Object.is(left, right)) return [];
  if (Array.isArray(left) && Array.isArray(right)) {
    const changes = [];
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      changes.push(...changedFields(left[index], right[index], `${prefix}[${index}]`));
    }
    return changes;
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const changes = [];
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      if (key === 'role_id') continue;
      changes.push(...changedFields(left[key], right[key], prefix ? `${prefix}.${key}` : key));
    }
    return changes;
  }
  return [{ path: prefix || '$', before: left, after: right }];
}

function roleIds(value) {
  if (Array.isArray(value)) return value.flatMap(roleIds);
  if (!isPlainObject(value)) return [];
  return typeof value.role_id === 'string' && value.role_id.trim() ? [value.role_id] : [];
}

function annotateViolations(violations, cases, contract) {
  const pairs = new Map(cases.pairs.map((pair) => [pair.pair_id, pair]));
  const baseRoles = new Map(cases.base.map((role) => [role.role_id, role]));
  const declaredDomain = cases.definition?.fixture_domain ?? contract.fixture_domain;
  return violations.map((violation) => {
    const pair = pairs.get(violation.case_id);
    const baseRoleId = violation.rule_id === 'G9' ? violation.case_id.slice(3) : null;
    const baseRole = baseRoleId ? baseRoles.get(baseRoleId) : null;
    const metadata = pair ?? cases.base_metadata?.[baseRoleId] ?? {};
    const identifiers = [...new Set(roleIds(pair?.base ?? baseRole))].sort();
    const changes = pair ? changedFields(pair.base, pair.transformed) : [];
    return {
      ...violation,
      changed_field_count: changes.length,
      fixture_class: metadata.fixture_class ?? 'generated',
      value_class: metadata.value_class ?? 'interior',
      role_id: identifiers[0] ?? violation.case_id,
      declared_domain: declaredDomain,
    };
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

function exactFactorSet(terms, expectedFactors) {
  if (!Array.isArray(terms) || terms.some((term) => !isPlainObject(term) || typeof term.factor !== 'string')) return false;
  const observed = terms.map((term) => term.factor);
  return observed.length === expectedFactors.length
    && new Set(observed).size === observed.length
    && expectedFactors.every((factor) => observed.includes(factor));
}

function scoredRoleIssues(role, contract) {
  const issues = [];
  const recommendations = new Set(Object.keys(contract.recommendation_order));
  const machineValid = recommendations.has(role.machine_recommendation);
  const finalValid = recommendations.has(role.recommendation);
  if (typeof role.composite !== 'number' || !Number.isFinite(role.composite)) issues.push('composite-not-finite');
  if (!machineValid) issues.push('machine-recommendation-invalid');
  if (!finalValid) issues.push('recommendation-invalid');

  if (!Object.hasOwn(role, 'override')) {
    issues.push('override-field-missing');
  } else if (role.override === null) {
    if (machineValid && finalValid && role.recommendation !== role.machine_recommendation) {
      issues.push('recommendation-not-machine-without-override');
    }
  } else if (!isPlainObject(role.override)) {
    issues.push('override-invalid');
  } else {
    const overrideDecisionValid = recommendations.has(role.override.decision);
    if (!overrideDecisionValid) issues.push('override-decision-invalid');
    if (typeof role.override.reason !== 'string' || !role.override.reason.trim()) issues.push('override-reason-invalid');
    if (overrideDecisionValid && finalValid && role.recommendation !== role.override.decision) {
      issues.push('recommendation-not-override-decision');
    }
  }

  if (!isPlainObject(role.trace)) {
    issues.push('trace-not-object');
    return issues;
  }
  const expectedVotes = Object.keys(contract.implementation_snapshot.weights);
  const expectedGates = Object.keys(contract.required_gates);
  if (!exactFactorSet(role.trace.votes, expectedVotes)) issues.push('trace-vote-factor-set-mismatch');
  if (!exactFactorSet(role.trace.gates, expectedGates)) issues.push('trace-gate-factor-set-mismatch');
  if (Array.isArray(role.trace.votes)) {
    for (const vote of role.trace.votes) {
      if (!isPlainObject(vote)) {
        issues.push('trace-vote-not-object');
        continue;
      }
      for (const field of ['value', 'weight', 'contribution']) {
        if (typeof vote[field] !== 'number' || !Number.isFinite(vote[field])) issues.push(`trace-vote-${field}-not-finite`);
      }
      if (typeof vote.source !== 'string' || !vote.source.trim()) issues.push('trace-vote-source-invalid');
    }
  }
  if (Array.isArray(role.trace.gates)) {
    for (const gate of role.trace.gates) {
      if (!isPlainObject(gate)) {
        issues.push('trace-gate-not-object');
        continue;
      }
      if (typeof gate.multiplier !== 'number' || !Number.isFinite(gate.multiplier)) {
        issues.push('trace-gate-multiplier-not-finite');
      }
      if (typeof gate.source !== 'string' || !gate.source.trim()) issues.push('trace-gate-source-invalid');
    }
  }
  if (typeof role.trace.vote_sum !== 'number' || !Number.isFinite(role.trace.vote_sum)) issues.push('trace-vote-sum-not-finite');
  if (typeof role.trace.gate_product !== 'number' || !Number.isFinite(role.trace.gate_product)) issues.push('trace-gate-product-not-finite');
  if (typeof role.trace.arithmetic !== 'string' || !role.trace.arithmetic.trim()) issues.push('trace-arithmetic-invalid');
  return issues;
}

function adapterOutputIssues(inputRoles, output, contract) {
  if (!isPlainObject(output)) return ['output-not-object'];
  if (!Array.isArray(output.roles)) return ['roles-not-array'];
  const issues = [];
  if (output.roles.length !== inputRoles.length) issues.push('role-count-mismatch');
  const expectedIds = inputRoles.map((role) => role?.role_id);
  const outputIds = [];
  for (const role of output.roles) {
    if (!isPlainObject(role) || typeof role.role_id !== 'string' || !role.role_id.trim()) issues.push('invalid-role-id');
    else {
      outputIds.push(role.role_id);
      issues.push(...scoredRoleIssues(role, contract));
    }
  }
  if (new Set(outputIds).size !== outputIds.length) issues.push('duplicate-role-id');
  const expectedSet = new Set(expectedIds);
  const outputSet = new Set(outputIds);
  if (outputIds.some((roleId) => !expectedSet.has(roleId))) issues.push('unexpected-role-id');
  if (expectedIds.some((roleId) => !outputSet.has(roleId))) issues.push('missing-role-id');
  return [...new Set(issues)].sort();
}

function outputValidatedAdapter(adapter, contract, validationObservations, adapterErrors) {
  let invocationNumber = 0;
  return (args) => {
    invocationNumber += 1;
    let output;
    try {
      output = adapter(args);
    } catch (error) {
      const errorCode = typeof error?.code === 'string' ? error.code : 'UNSTABLE_ERROR';
      if (errorCode !== 'INVALID_INPUT') {
        adapterErrors.push({
          rule_id: 'ADAPTER_ERROR',
          case_id: `ADAPTER_ERROR:invocation-${String(invocationNumber).padStart(4, '0')}`,
          error_code: errorCode,
        });
      }
      throw error;
    }
    const issues = adapterOutputIssues(args.roles, output, contract);
    if (issues.length) {
      for (const validationClass of issues) {
        validationObservations.push({
          rule_id: 'ADAPTER_OUTPUT',
          case_id: `ADAPTER_OUTPUT:invocation-${String(invocationNumber).padStart(4, '0')}:${validationClass}`,
          validation_class: validationClass,
          error_code: 'INVALID_ADAPTER_OUTPUT',
        });
      }
      const error = new Error('adapter output does not preserve input role cardinality and identity');
      error.code = 'INVALID_ADAPTER_OUTPUT';
      throw error;
    }
    return output;
  };
}

function singleRoleResult(adapter, role) {
  const invocation = invoke(adapter, [role]);
  return { ...invocation, role: invocation.output ? observedRole(invocation.output, role.role_id) : null };
}

function caseId(pair) {
  return pair.pair_id;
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

function canonicalEqual(left, right) {
  if (left === undefined || right === undefined) return left === right;
  return canonicalJson(left) === canonicalJson(right);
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

function closedGatesAreExplicit(contract, pair, baseScored, transformedScored) {
  const closedFactors = Object.keys(contract.required_gates).filter((factor) => pair.base[factor]?.factor === 0);
  return closedFactors.every((factor) => [
    [baseScored, pair.base],
    [transformedScored, pair.transformed],
  ].every(([scored, input]) => {
    const terms = Array.isArray(scored?.trace?.gates)
      ? scored.trace.gates.filter((gate) => gate?.factor === factor)
      : [];
    return terms.length === 1 && terms[0].multiplier === 0 && terms[0].source === input[factor].source;
  }));
}

function evaluateG7(contract, adapter, pairs, observations, violations, validationObservations) {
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
    const machineIsolationHeld = base.error_code === null && transformed.error_code === null
      && base.role?.composite === transformed.role?.composite
      && base.role?.machine_recommendation === transformed.role?.machine_recommendation
      && base.role?.reason === transformed.role?.reason
      && canonicalEqual(base.role?.trace, transformed.role?.trace);
    const documentedOverrideHeld = base.role?.override == null
      && isPlainObject(transformed.role?.override)
      && canonicalEqual(transformed.role.override, pair.transformed.override)
      && transformed.role?.recommendation === pair.transformed.override.decision;
    const closedGateHeld = closedGatesAreExplicit(contract, pair, base.role, transformed.role);
    const held = machineIsolationHeld && documentedOverrideHeld && closedGateHeld;
    record(observations, 'G7', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G7', id, 'override was not preserved as a distinct final decision or altered machine-owned fields');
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

function traceIssues(scored, acceptedRole, contract) {
  const issues = [];
  const trace = scored?.trace;
  if (!isPlainObject(trace) || !Array.isArray(trace.votes) || !Array.isArray(trace.gates)) return ['trace must contain vote and gate arrays'];
  const allowedSources = new Set(contract.allowed_sources);
  const declaredWeights = contract.implementation_snapshot.weights;
  const expectedVoteFactors = Object.keys(declaredWeights).sort();
  const observedVoteFactors = trace.votes.map((vote) => vote?.factor).sort();
  if (canonicalJson(observedVoteFactors) !== canonicalJson(expectedVoteFactors)) issues.push('required vote trace factors mismatch');
  const expectedVoteSum = expectedVoteFactors.reduce(
    (sum, factor) => sum + acceptedRole[factor].p * declaredWeights[factor],
    0,
  );
  for (const vote of trace.votes) {
    const factor = vote?.factor;
    const evidence = acceptedRole?.[factor];
    const declaredWeight = declaredWeights[factor];
    if (!evidence || typeof declaredWeight !== 'number') {
      issues.push(`vote not declared by input and contract: ${factor ?? '<missing>'}`);
      continue;
    }
    const expectedContribution = evidence.p * declaredWeight;
    if (!approximatelyEqual(vote?.value, evidence.p)) issues.push(`vote value mismatch: ${factor}`);
    if (!approximatelyEqual(vote?.weight, declaredWeight)) issues.push(`vote weight mismatch: ${factor}`);
    if (!approximatelyEqual(vote?.contribution, expectedContribution)) issues.push(`vote contribution mismatch: ${factor}`);
    if (!allowedSources.has(vote?.source)) issues.push(`vote source not allowed: ${vote?.factor ?? '<missing>'}`);
    if (vote?.source !== evidence.source) issues.push(`vote source does not match accepted input: ${factor}`);
  }
  if (!approximatelyEqual(trace.vote_sum, expectedVoteSum)) issues.push('vote_sum mismatch');
  const expectedGateFactors = Object.keys(contract.required_gates).sort();
  const observedGateFactors = trace.gates.map((gate) => gate?.factor).sort();
  if (canonicalJson(observedGateFactors) !== canonicalJson(expectedGateFactors)) issues.push('required gate trace factors mismatch');
  const expectedGateProduct = expectedGateFactors.reduce(
    (product, factor) => product * acceptedRole[factor].factor,
    1,
  );
  for (const gate of trace.gates) {
    const factor = gate?.factor;
    const evidence = acceptedRole?.[factor];
    if (!evidence || !(factor in contract.required_gates)) {
      issues.push(`gate not declared by input and contract: ${factor ?? '<missing>'}`);
      continue;
    }
    if (!approximatelyEqual(gate?.multiplier, evidence.factor)) issues.push(`gate multiplier mismatch: ${factor}`);
    if (!allowedSources.has(gate?.source)) issues.push(`gate source not allowed: ${gate?.factor ?? '<missing>'}`);
    if (gate?.source !== evidence.source) issues.push(`gate source does not match accepted input: ${factor}`);
  }
  if (!approximatelyEqual(trace.gate_product, expectedGateProduct)) issues.push('gate_product mismatch');
  if (!approximatelyEqual(scored?.composite, expectedVoteSum * expectedGateProduct)) issues.push('composite mismatch');
  return issues;
}

function evaluateG9(contract, adapter, baseCases, observations, violations) {
  const invocation = invoke(adapter, baseCases);
  for (const role of baseCases) {
    const id = `G9:${role.role_id}`;
    const scored = invocation.output ? observedRole(invocation.output, role.role_id) : null;
    const issues = invocation.error_code === null ? traceIssues(scored, role, contract) : [`adapter error: ${invocation.error_code}`];
    const held = issues.length === 0;
    record(observations, 'G9', id, held ? 'held' : 'violated');
    if (!held) violate(violations, 'G9', id, 'emitted trace did not independently reconcile', issues);
  }
}

function evaluateG10(adapter, baseCases, observations, violations) {
  const id = 'G10:identical-domain-replay';
  const first = invoke(adapter, baseCases);
  const second = invoke(adapter, baseCases);
  const held = first.error_code === null && second.error_code === null
    && canonicalJson(normalizeDecisionContent(first.output)) === canonicalJson(normalizeDecisionContent(second.output));
  record(observations, 'G10', id, held ? 'held' : 'violated');
  if (!held) violate(violations, 'G10', id, 'normalized decision content changed between identical invocations', {
    first_error_code: first.error_code,
    second_error_code: second.error_code,
  });
}

function expectedSnapshotRecommendation(contract, item, independentComposite) {
  const snapshot = contract.implementation_snapshot;
  if (item.snapshot_field === 'consider_floor') {
    const validPosition = item.position === 'below'
      ? independentComposite < snapshot.consider_floor
      : item.position === 'at'
        ? independentComposite === snapshot.consider_floor
        : item.position === 'above'
          && independentComposite > snapshot.consider_floor
          && independentComposite < snapshot.apply_threshold;
    return { valid_position: validPosition, recommendation: item.position === 'below' ? 'Skip' : 'Consider' };
  }
  if (item.snapshot_field === 'apply_threshold') {
    const validPosition = item.position === 'below'
      ? independentComposite < snapshot.apply_threshold && independentComposite >= snapshot.consider_floor
      : item.position === 'at'
        ? independentComposite === snapshot.apply_threshold
        : item.position === 'above' && independentComposite > snapshot.apply_threshold;
    return { valid_position: validPosition, recommendation: item.position === 'below' ? 'Consider' : 'Apply' };
  }
  if (item.snapshot_field === 'soft_timeline_threshold') {
    const validPosition = item.position === 'above-apply-threshold'
      && independentComposite > snapshot.apply_threshold
      && item.role.timeline.factor > snapshot.gate_zero
      && item.role.timeline.factor < snapshot.soft_timeline_threshold;
    return { valid_position: validPosition, recommendation: 'Consider' };
  }
  return { valid_position: false, recommendation: null };
}

function independentSnapshotComposite(contract, role) {
  const voteSum = Object.entries(contract.implementation_snapshot.weights)
    .reduce((sum, [factor, weight]) => sum + role[factor].p * weight, 0);
  const gateProduct = Object.keys(contract.required_gates)
    .reduce((product, factor) => product * role[factor].factor, 1);
  return Number((voteSum * gateProduct).toFixed(4));
}

function evaluateSnapshotClassification(contract, adapter, cases) {
  const observations = [];
  for (const item of cases) {
    const result = singleRoleResult(adapter, item.role);
    const expectedComposite = independentSnapshotComposite(contract, item.role);
    const expected = expectedSnapshotRecommendation(contract, item, expectedComposite);
    const held = result.error_code === null
      && expected.valid_position
      && approximatelyEqual(expectedComposite, item.target_composite)
      && approximatelyEqual(result.role?.composite, expectedComposite)
      && result.role?.machine_recommendation === expected.recommendation;
    observations.push({
      snapshot_id: item.snapshot_id,
      snapshot_field: item.snapshot_field,
      position: item.position,
      expected_composite: expectedComposite,
      observed_composite: result.role?.composite ?? null,
      expected_machine_recommendation: expected.recommendation,
      observed_machine_recommendation: result.role?.machine_recommendation ?? null,
      status: held ? 'held' : 'violated',
    });
  }
  const heldMembers = observations.filter((item) => item.status === 'held').map((item) => item.snapshot_id);
  const violatedMembers = observations.filter((item) => item.status === 'violated').map((item) => item.snapshot_id);
  return {
    observations,
    held: { numerator: heldMembers.length, denominator: observations.length, members: heldMembers },
    violated: { numerator: violatedMembers.length, denominator: observations.length, members: violatedMembers },
  };
}

function pairedCoverage(contract, pairs, observations, violations) {
  const pairedRuleIds = contract.rules.map((rule) => rule.id).filter((ruleId) => /^G[1-8]$/.test(ruleId));
  const identifierCounts = new Map();
  for (const pair of pairs) {
    if (typeof pair?.pair_id === 'string' && pair.pair_id.trim()) {
      identifierCounts.set(pair.pair_id, (identifierCounts.get(pair.pair_id) ?? 0) + 1);
    }
  }
  const covered = new Map();
  for (const ruleId of pairedRuleIds) {
    const witnesses = pairs.filter((pair) => pair?.relation_id === ruleId);
    const identifiersAreUnique = witnesses.length > 0 && witnesses.every((pair) => (
      typeof pair?.pair_id === 'string'
      && pair.pair_id.trim()
      && identifierCounts.get(pair.pair_id) === 1
    ));
    if (!identifiersAreUnique) {
      const id = `${ruleId}:coverage`;
      record(observations, ruleId, id, 'violated');
      violate(violations, ruleId, id, witnesses.length === 0
        ? 'declared paired relation has no witness'
        : 'declared paired relation witnesses lack unique stable identifiers');
      covered.set(ruleId, []);
    } else {
      covered.set(ruleId, witnesses);
    }
  }
  return covered;
}

/** Evaluate a scorer adapter solely through its public input/output contract. */
export function evaluateAdapter({ contract, adapter, cases }) {
  validateContract(contract);
  if (typeof adapter !== 'function') throw new TypeError('adapter must be a function');
  if (!isPlainObject(cases) || !Array.isArray(cases.base) || cases.base.length === 0
    || !Array.isArray(cases.pairs) || !Array.isArray(cases.snapshot_classification)
    || cases.snapshot_classification.length === 0) {
    throw new TypeError('cases must contain non-empty base and snapshot-classification arrays plus a pairs array');
  }
  const declaredRuleIds = new Set(contract.rules.map((rule) => rule.id));
  const observations = [];
  const violations = [];
  const validationObservations = [];
  const adapterErrors = [];
  const checkedAdapter = outputValidatedAdapter(adapter, contract, validationObservations, adapterErrors);
  const coveredPairs = pairedCoverage(contract, cases.pairs, observations, violations);
  const pairsFor = (ruleId) => coveredPairs.get(ruleId) ?? [];

  if (declaredRuleIds.has('G1')) evaluateG1(checkedAdapter, pairsFor('G1'), observations, violations);
  if (declaredRuleIds.has('G2')) evaluateG2(checkedAdapter, pairsFor('G2'), observations, violations);
  if (declaredRuleIds.has('G3')) evaluateG3(contract, checkedAdapter, pairsFor('G3'), observations, violations);
  if (declaredRuleIds.has('G4')) evaluateG4(checkedAdapter, pairsFor('G4'), observations, violations);
  if (declaredRuleIds.has('G5')) evaluateG5(checkedAdapter, pairsFor('G5'), observations, violations);
  if (declaredRuleIds.has('G6')) evaluateG6(checkedAdapter, pairsFor('G6'), observations, violations);
  if (declaredRuleIds.has('G7')) evaluateG7(contract, checkedAdapter, pairsFor('G7'), observations, violations, validationObservations);
  if (declaredRuleIds.has('G8')) evaluateG8(checkedAdapter, pairsFor('G8'), observations, violations, validationObservations);
  if (declaredRuleIds.has('G9')) evaluateG9(contract, checkedAdapter, cases.base, observations, violations);
  if (declaredRuleIds.has('G10')) evaluateG10(checkedAdapter, cases.base, observations, violations);
  const snapshotClassification = evaluateSnapshotClassification(
    contract,
    checkedAdapter,
    cases.snapshot_classification,
  );

  return {
    adapter_id: adapter.adapter_id || adapter.name || 'anonymous-adapter',
    observations: stableSort(observations),
    violations: stableSort(annotateViolations(violations, cases, contract)),
    validation_observations: stableSort(validationObservations),
    adapter_errors: stableSort(adapterErrors),
    snapshot_classification: snapshotClassification,
  };
}
