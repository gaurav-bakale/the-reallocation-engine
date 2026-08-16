import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { loadContract, sha256 } from './contract.mjs';
import { generateCases, loadNamedCases } from './cases.mjs';
import { evaluateAdapter } from './invariants.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';

const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
const namedPath = path.resolve('scripts/gateproof/fixtures/named-cases.json');

function productionAdapter({ roles, profile }) {
  return { roles: scoreRoles(roles, profile) };
}
productionAdapter.adapter_id = 'production';

function invalidInput() {
  const error = new Error('independent fake rejected invalid input');
  error.code = 'INVALID_INPUT';
  return error;
}

function independentlyScore(role) {
  const voteFactors = Object.keys(contract.implementation_snapshot.weights);
  for (const factor of voteFactors) {
    const evidence = role[factor];
    if (evidence == null || typeof evidence !== 'object' || Array.isArray(evidence)
      || typeof evidence.p !== 'number' || !Number.isFinite(evidence.p) || evidence.p < 0 || evidence.p > 1
      || !contract.allowed_sources.includes(evidence.source)) throw invalidInput();
  }
  const gateFactors = Object.keys(contract.required_gates);
  for (const factor of gateFactors) {
    const evidence = role[factor];
    if (evidence == null || typeof evidence !== 'object' || Array.isArray(evidence)
      || typeof evidence.factor !== 'number' || !Number.isFinite(evidence.factor)
      || evidence.factor < contract.required_gates[factor].min || evidence.factor > contract.required_gates[factor].max
      || !contract.allowed_sources.includes(evidence.source)) throw invalidInput();
  }
  if (role.override && (typeof role.override.reason !== 'string' || !role.override.reason.trim())) throw invalidInput();

  const votes = voteFactors.map((factor) => {
    const value = role[factor].p;
    const weight = contract.implementation_snapshot.weights[factor];
    return { factor, value, weight, contribution: Number((value * weight).toFixed(4)), source: role[factor].source };
  });
  const voteSum = votes.reduce((sum, vote) => sum + vote.value * vote.weight, 0);
  const gates = gateFactors.map((factor) => ({ factor, multiplier: role[factor].factor, source: role[factor].source }));
  const gateProduct = gates.reduce((product, gate) => product * gate.multiplier, 1);
  const composite = Number((voteSum * gateProduct).toFixed(4));
  const closed = gates.some((gate) => gate.multiplier <= contract.implementation_snapshot.gate_zero);
  const thresholdRecommendation = closed
    ? 'Skip'
    : composite >= contract.implementation_snapshot.apply_threshold
      ? 'Apply'
      : composite >= contract.implementation_snapshot.consider_floor ? 'Consider' : 'Skip';
  const machineRecommendation = thresholdRecommendation === 'Apply'
    && role.timeline.factor < contract.implementation_snapshot.soft_timeline_threshold
    ? 'Consider'
    : thresholdRecommendation;
  const override = role.override ? structuredClone(role.override) : null;
  return {
    role_id: role.role_id,
    company: role.company ?? null,
    title: role.title ?? null,
    composite,
    recommendation: override ? override.decision : machineRecommendation,
    machine_recommendation: machineRecommendation,
    reason: `independent machine decision: ${machineRecommendation}`,
    override,
    trace: {
      votes,
      vote_sum: Number(voteSum.toFixed(4)),
      gates,
      gate_product: Number(gateProduct.toFixed(4)),
      arithmetic: 'independent fake trace',
    },
  };
}

function independentAdapter({ roles }) {
  return { roles: roles.map(independentlyScore) };
}
independentAdapter.adapter_id = 'independent-contract-fixture';

function mutateIndependent(adapterId, mutate, onError) {
  const adapter = ({ roles, profile }) => {
    try {
      const output = independentAdapter({ roles, profile });
      return mutate(structuredClone(output), structuredClone(roles));
    } catch (error) {
      if (onError) return onError(error, structuredClone(roles), profile);
      throw error;
    }
  };
  adapter.adapter_id = adapterId;
  return adapter;
}

function violationIds(evaluation) {
  return new Set(evaluation.violations.map((violation) => violation.rule_id));
}

test('named cases are fictional, complete, and returned in stable role order', () => {
  const roles = loadNamedCases(namedPath);
  assert.deepEqual(roles.map((role) => role.role_id), [
    'named-ch11-non-sponsor',
    'named-ch11-proven-sponsor',
    'named-ch16-impossible-timeline',
    'named-documented-override',
    'named-ghost-posting',
    'named-soft-timeline-above-threshold',
  ]);
  for (const role of roles) {
    for (const [factor, valueKey] of [['sponsorship', 'p'], ['fit', 'p'], ['role_quality', 'p'], ['liveness', 'factor'], ['timeline', 'factor']]) {
      assert.equal(typeof role[factor][valueKey], 'number', `${role.role_id}.${factor}.${valueKey}`);
      assert.ok(contract.allowed_sources.includes(role[factor].source), `${role.role_id}.${factor}.source`);
    }
  }
});

test('case generation and its definition fingerprint are stable', () => {
  const first = generateCases(contract);
  const second = generateCases(structuredClone(contract));

  assert.deepEqual(first, second);
  assert.match(first.definition.fingerprint, /^[a-f0-9]{64}$/);
  assert.match(first.definition.named_fixture_fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(first.definition.fixture_domain, 'gateproof-v1');
  assert.deepEqual(first.definition.representative_values, {
    votes: [0, 0.5, 1],
    gates: [0, 0.05, 0.5, 1],
    invalid_classes: ['missing', 'nonnumeric', 'nonfinite', 'negative', 'above-one', 'malformed'],
  });
  assert.deepEqual(first.definition.recommendation_boundaries, [
    { boundary_id: 'consider-floor', composite: 0.2 },
    { boundary_id: 'apply-threshold', composite: 0.3 },
  ]);
  assert.deepEqual(first.definition.boundary_allocation_order, ['fit', 'role_quality', 'sponsorship']);
  assert.deepEqual(first.definition.snapshot_classification_order, [
    'SNAPSHOT:consider-floor:below',
    'SNAPSHOT:consider-floor:at',
    'SNAPSHOT:consider-floor:above',
    'SNAPSHOT:apply-threshold:below',
    'SNAPSHOT:apply-threshold:at',
    'SNAPSHOT:apply-threshold:above',
    'SNAPSHOT:soft-timeline:above-apply-threshold',
  ]);
  assert.equal(first.snapshot_classification.length, 7);
  for (const { boundary_id: boundaryId, composite } of first.definition.recommendation_boundaries) {
    const role = first.base.find((candidate) => candidate.role_id === `boundary-${boundaryId}`);
    assert.ok(role, `missing ${boundaryId} witness`);
    const voteSum = Object.entries(contract.implementation_snapshot.weights)
      .reduce((sum, [factor, weight]) => sum + role[factor].p * weight, 0);
    assert.ok(Math.abs(voteSum * role.liveness.factor * role.timeline.factor - composite) <= 1e-12);
  }
  assert.deepEqual([...first.base].map((role) => role.role_id), [...first.base].map((role) => role.role_id).sort());
  assert.deepEqual([...first.pairs].map((pair) => pair.relation_id), [...first.pairs].map((pair) => pair.relation_id).sort());
});

test('G3 covers every ordered higher-to-lower pair for both representative gates', () => {
  const pairs = generateCases(contract).pairs.filter((pair) => pair.relation_id === 'G3');
  const expected = [];
  for (const gate of ['liveness', 'timeline']) {
    for (const higher of [0, 0.05, 0.5, 1]) {
      for (const lower of [0, 0.05, 0.5, 1]) {
        if (higher > lower) expected.push(`G3:${gate}-lowered:${higher}-to-${lower}`);
      }
    }
  }
  assert.deepEqual(pairs.map((pair) => pair.pair_id).sort(), expected.sort());
});

test('G3 catches an interior reversal between representative gate levels', () => {
  const interiorReversalAdapter = mutateIndependent('interior-gate-reversal', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].liveness.factor === 0.05) scored.composite = 0.19;
      if (roles[index].liveness.factor === 0.5) scored.composite = 0.10;
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: interiorReversalAdapter });

  assert.ok(evaluation.violations.some((item) => (
    item.rule_id === 'G3' && item.case_id === 'G3:liveness-lowered:0.5-to-0.05'
  )));
});

test('G4 covers every distinct representative valid gate swap and remains numeric-only', () => {
  const pairs = generateCases(contract).pairs.filter((pair) => pair.relation_id === 'G4');
  assert.deepEqual(pairs.map((pair) => pair.pair_id).sort(), [
    'G4:gate-swap:0-0.05',
    'G4:gate-swap:0-0.5',
    'G4:gate-swap:0-1',
    'G4:gate-swap:0.05-0.5',
    'G4:gate-swap:0.05-1',
    'G4:gate-swap:0.5-1',
  ]);
});

test('G6 covers every ordered allowed source-label transition for every factor', () => {
  const pairs = generateCases(contract).pairs.filter((pair) => pair.relation_id === 'G6');
  const expected = [];
  for (const factor of ['sponsorship', 'fit', 'role_quality', 'liveness', 'timeline']) {
    for (const from of contract.allowed_sources) {
      for (const to of contract.allowed_sources) {
        if (from !== to) expected.push(`G6:${factor}-source:${from}-to-${to}`);
      }
    }
  }
  assert.equal(new Set(pairs.map((pair) => pair.pair_id)).size, 30);
  assert.deepEqual(pairs.map((pair) => pair.pair_id).sort(), expected.sort());
});

test('snapshot classifier independently rejects exact Apply-threshold misclassification', () => {
  const wrongThresholdAdapter = mutateIndependent('wrong-apply-threshold', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].role_id === 'snapshot-apply-threshold-at') {
        scored.machine_recommendation = 'Consider';
        scored.recommendation = 'Consider';
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: wrongThresholdAdapter });

  assert.deepEqual(evaluation.snapshot_classification.violated.members, ['SNAPSHOT:apply-threshold:at']);
  assert.equal(evaluation.snapshot_classification.violated.numerator, 1);
  assert.equal(evaluation.snapshot_classification.violated.denominator, 7);
});

test('production satisfies all declared implementation-snapshot classifications including soft timeline', () => {
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: productionAdapter });

  assert.equal(evaluation.snapshot_classification.observations.length, 7);
  assert.deepEqual(evaluation.snapshot_classification.held, {
    numerator: 7,
    denominator: 7,
    members: [
      'SNAPSHOT:consider-floor:below',
      'SNAPSHOT:consider-floor:at',
      'SNAPSHOT:consider-floor:above',
      'SNAPSHOT:apply-threshold:below',
      'SNAPSHOT:apply-threshold:at',
      'SNAPSHOT:apply-threshold:above',
      'SNAPSHOT:soft-timeline:above-apply-threshold',
    ],
  });
  assert.deepEqual(evaluation.snapshot_classification.violated, { numerator: 0, denominator: 7, members: [] });
});

test('boundary allocation and fingerprints do not depend on contract weight insertion order', () => {
  const reorderedContract = structuredClone(contract);
  reorderedContract.implementation_snapshot.weights = {
    fit: contract.implementation_snapshot.weights.fit,
    role_quality: contract.implementation_snapshot.weights.role_quality,
    sponsorship: contract.implementation_snapshot.weights.sponsorship,
  };
  const canonicalCases = generateCases(contract);
  const reorderedCases = generateCases(reorderedContract);
  const boundaryRoles = (cases) => cases.base.filter((role) => role.role_id.startsWith('boundary-'));

  assert.deepEqual(boundaryRoles(reorderedCases), boundaryRoles(canonicalCases));
  assert.equal(sha256(reorderedCases.base), sha256(canonicalCases.base));
  assert.equal(reorderedCases.definition.fingerprint, canonicalCases.definition.fingerprint);
});

test('generated relation witnesses have unique stable identifiers', () => {
  const first = generateCases(contract);
  const second = generateCases(structuredClone(contract));
  const firstIds = first.pairs.map((pair) => pair.pair_id);

  assert.ok(firstIds.every((pairId) => typeof pairId === 'string' && pairId.trim()));
  assert.equal(new Set(firstIds).size, firstIds.length);
  assert.deepEqual(firstIds, second.pairs.map((pair) => pair.pair_id));
});

test('G1 catches an additive gate adapter', () => {
  const additiveGateAdapter = mutateIndependent('additive-gates', (output, roles) => {
    output.roles.forEach((scored, index) => {
      const role = roles[index];
      if (role.liveness.factor === 0 || role.timeline.factor === 0) {
        scored.composite = 0.4;
        scored.machine_recommendation = 'Apply';
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: additiveGateAdapter });

  assert.ok(violationIds(evaluation).has('G1'));
});

test('production adapter satisfies zero-gate annihilation', () => {
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: productionAdapter });
  assert.equal(evaluation.violations.filter((item) => item.rule_id === 'G1').length, 0);
});

test('G2 catches a closed gate rescued by stronger votes', () => {
  const voteRescueAdapter = mutateIndependent('vote-rescue', (output, roles) => {
    output.roles.forEach((scored, index) => {
      const role = roles[index];
      if ((role.liveness.factor === 0 || role.timeline.factor === 0) && role.fit.p === 1) {
        scored.machine_recommendation = 'Apply';
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: voteRescueAdapter });

  assert.ok(violationIds(evaluation).has('G2'));
});

test('G3 catches a lower gate that improves numeric or ordered recommendation output', () => {
  const invertedGateAdapter = mutateIndependent('inverted-gate', (output, roles) => {
    output.roles.forEach((scored, index) => {
      scored.composite = Number((1 - roles[index].liveness.factor).toFixed(4));
      scored.machine_recommendation = roles[index].liveness.factor < 0.5 ? 'Apply' : 'Skip';
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: invertedGateAdapter });

  assert.ok(violationIds(evaluation).has('G3'));
});

test('G4 catches gate arithmetic that depends on gate position', () => {
  const positionalGateAdapter = mutateIndependent('positional-gate', (output, roles) => {
    output.roles.forEach((scored, index) => {
      scored.composite = Number((scored.composite + roles[index].liveness.factor / 10).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: positionalGateAdapter });

  assert.ok(violationIds(evaluation).has('G4'));
});

test('G4 compares numeric composites only, not asymmetric recommendations', () => {
  const asymmetricRecommendationAdapter = mutateIndependent('asymmetric-recommendation', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].liveness.factor < roles[index].timeline.factor) {
        scored.machine_recommendation = 'Apply';
        scored.recommendation = 'Apply';
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: asymmetricRecommendationAdapter });

  assert.equal(evaluation.violations.filter((item) => item.rule_id === 'G4').length, 0);
});

test('G5 catches order-dependent role decision content', () => {
  const orderDependentAdapter = mutateIndependent('order-dependent', (output) => {
    output.roles.forEach((scored, index) => {
      scored.composite = Number((scored.composite + index / 100).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: orderDependentAdapter });

  assert.ok(violationIds(evaluation).has('G5'));
});

test('G6 catches source labels interfering with arithmetic', () => {
  const provenanceArithmeticAdapter = mutateIndependent('provenance-arithmetic', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].liveness.source === 'model-judgment') scored.composite = Number((scored.composite + 0.1).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: provenanceArithmeticAdapter });

  assert.ok(violationIds(evaluation).has('G6'));
});

test('G7 catches an override that rewrites machine-owned decision fields', () => {
  const overrideRewriteAdapter = mutateIndependent('override-rewrites-machine', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].override) {
        scored.machine_recommendation = roles[index].override.decision;
        scored.reason = roles[index].override.reason;
        scored.trace.vote_sum = 1;
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: overrideRewriteAdapter });

  assert.ok(violationIds(evaluation).has('G7'));
});

test('G7 catches an adapter that drops a documented override and collapses the final decision into the machine decision', () => {
  const overrideDroppingAdapter = mutateIndependent('override-dropped', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].override) {
        scored.override = null;
        scored.recommendation = scored.machine_recommendation;
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: overrideDroppingAdapter });

  assert.ok(violationIds(evaluation).has('G7'));
});

test('G7 catches closed-gate trace removal even when both compared outputs remove the same gate', () => {
  const gateDroppingAdapter = mutateIndependent('closed-gate-trace-dropped', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].liveness.factor === 0 || roles[index].timeline.factor === 0) {
        scored.trace.gates = [];
        scored.trace.gate_product = 0;
      }
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: gateDroppingAdapter });

  assert.ok(violationIds(evaluation).has('G7'));
});

test('G7 reports a stable violation when an adapter deletes the override field', () => {
  const missingOverrideFieldAdapter = mutateIndependent('override-field-deleted', (output, roles) => {
    output.roles.forEach((scored, index) => {
      if (roles[index].override) delete scored.override;
    });
    return output;
  });
  let evaluation;

  assert.doesNotThrow(() => {
    evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: missingOverrideFieldAdapter });
  });
  assert.ok(violationIds(evaluation).has('G7'));
  assert.ok(evaluation.violations.some((item) => item.rule_id === 'G7' && item.case_id === 'G7:documented-override'));
});

test('G8 catches missing, malformed, nonnumeric, nonfinite, and out-of-domain gate acceptance', () => {
  const missingIsHealthyAdapter = mutateIndependent(
    'missing-is-healthy',
    (output) => output,
    (_error, roles) => ({
      roles: roles.map((role) => ({
        role_id: role.role_id,
        composite: 0.5,
        recommendation: 'Apply',
        machine_recommendation: 'Apply',
        reason: 'invalid input was accepted',
        override: null,
        trace: { votes: [], vote_sum: 0.5, gates: [], gate_product: 1 },
      })),
    }),
  );
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: missingIsHealthyAdapter });

  assert.ok(violationIds(evaluation).has('G8'));
  assert.deepEqual(new Set(evaluation.validation_observations
    .filter((item) => item.rule_id === 'G8')
    .map((item) => item.validation_class)), new Set([
    'missing', 'nonnumeric', 'nonfinite', 'negative', 'above-one', 'malformed',
  ]));
  assert.deepEqual(new Set(evaluation.validation_observations
    .filter((item) => item.rule_id === 'G8')
    .map((item) => item.required_gate)), new Set(['liveness', 'timeline']));
});

test('G8 observes production invalid input through the stable INVALID_INPUT code', () => {
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: productionAdapter });
  const invalid = evaluation.validation_observations;

  assert.ok(invalid.length > 0);
  assert.deepEqual(new Set(invalid.map((item) => item.error_code)), new Set(['INVALID_INPUT']));
  assert.equal(evaluation.violations.filter((item) => item.rule_id === 'G8').length, 0);
});

test('G9 catches independently unreconciled trace arithmetic', () => {
  const traceMismatchAdapter = mutateIndependent('trace-mismatch', (output) => {
    output.roles.forEach((scored) => {
      scored.trace.vote_sum = Number((scored.trace.vote_sum + 0.1).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: traceMismatchAdapter });

  assert.ok(violationIds(evaluation).has('G9'));
});

test('G9 catches a trace that omits a contract-required gate even when its remaining arithmetic reconciles', () => {
  const omittedTimelineTraceAdapter = mutateIndependent('trace-omits-timeline', (output) => {
    output.roles.forEach((scored) => {
      scored.trace.gates = scored.trace.gates.filter((gate) => gate.factor !== 'timeline');
      scored.trace.gate_product = scored.trace.gates.reduce((product, gate) => product * gate.multiplier, 1);
      scored.composite = Number((scored.trace.vote_sum * scored.trace.gate_product).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: omittedTimelineTraceAdapter });

  assert.ok(violationIds(evaluation).has('G9'));
});

test('G9 catches self-consistent trace arithmetic that doubles a contract-declared weight', () => {
  const doubledWeightAdapter = mutateIndependent('trace-doubles-weight', (output) => {
    output.roles.forEach((scored) => {
      const sponsorship = scored.trace.votes.find((vote) => vote.factor === 'sponsorship');
      sponsorship.weight *= 2;
      sponsorship.contribution = Number((sponsorship.value * sponsorship.weight).toFixed(4));
      scored.trace.vote_sum = Number(scored.trace.votes.reduce((sum, vote) => sum + vote.value * vote.weight, 0).toFixed(4));
      scored.composite = Number((scored.trace.vote_sum * scored.trace.gate_product).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: doubledWeightAdapter });

  assert.ok(violationIds(evaluation).has('G9'));
});

test('G9 catches a self-consistent trace that omits the required sponsorship vote', () => {
  const omittedSponsorshipAdapter = mutateIndependent('trace-omits-sponsorship', (output) => {
    output.roles.forEach((scored) => {
      scored.trace.votes = scored.trace.votes.filter((vote) => vote.factor !== 'sponsorship');
      scored.trace.vote_sum = Number(scored.trace.votes.reduce((sum, vote) => sum + vote.value * vote.weight, 0).toFixed(4));
      scored.composite = Number((scored.trace.vote_sum * scored.trace.gate_product).toFixed(4));
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: omittedSponsorshipAdapter });

  assert.ok(violationIds(evaluation).has('G9'));
});

test('G10 catches nondeterministic decision content', () => {
  let run = 0;
  const nondeterministicAdapter = mutateIndependent('nondeterministic-decision', (output) => {
    run += 1;
    output.roles.forEach((scored) => {
      scored.reason = `${scored.reason} run-${run}`;
    });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: nondeterministicAdapter });

  assert.ok(violationIds(evaluation).has('G10'));
});

test('G10 normalization ignores transient envelope formatting', () => {
  let run = 0;
  const transientEnvelopeAdapter = mutateIndependent('transient-envelope', (output) => {
    run += 1;
    return { ...output, generated_at: `2026-08-16T00:00:0${run}Z`, run_id: `run-${run}`, output_path: `/tmp/run-${run}.json` };
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: transientEnvelopeAdapter });

  assert.equal(evaluation.violations.filter((item) => item.rule_id === 'G10').length, 0);
});

test('duplicate adapter output role IDs produce stable violations and validation observations', () => {
  const duplicateRoleAdapter = mutateIndependent('duplicate-output-role', (output) => {
    if (output.roles.length) output.roles.push(structuredClone(output.roles[0]));
    return output;
  });
  const first = evaluateAdapter({ contract, cases: generateCases(contract), adapter: duplicateRoleAdapter });
  const second = evaluateAdapter({ contract, cases: generateCases(contract), adapter: duplicateRoleAdapter });

  assert.ok(first.violations.length > 0);
  assert.ok(first.validation_observations.some((item) => (
    item.error_code === 'INVALID_ADAPTER_OUTPUT' && item.validation_class === 'duplicate-role-id'
  )));
  assert.deepEqual(first, second);
});

test('extra adapter output roles produce stable violations and validation observations', () => {
  const extraRoleAdapter = mutateIndependent('extra-output-role', (output) => {
    if (output.roles.length) output.roles.push({ ...structuredClone(output.roles[0]), role_id: 'unexpected-extra-role' });
    return output;
  });
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: extraRoleAdapter });

  assert.ok(evaluation.violations.length > 0);
  assert.ok(evaluation.validation_observations.some((item) => (
    item.error_code === 'INVALID_ADAPTER_OUTPUT' && item.validation_class === 'unexpected-role-id'
  )));
});

test('declared paired relations G1-G8 cannot pass with an empty witness set', () => {
  const generated = generateCases(contract);
  const evaluation = evaluateAdapter({ contract, cases: { ...generated, pairs: [] }, adapter: independentAdapter });

  assert.deepEqual(
    [...new Set(evaluation.violations.map((item) => item.rule_id))].filter((ruleId) => /^G[1-8]$/.test(ruleId)),
    ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'],
  );
});

test('observation identifiers are unique and stable across the full production evaluation domain', () => {
  const cases = generateCases(contract);
  const first = evaluateAdapter({ contract, cases, adapter: productionAdapter });
  const second = evaluateAdapter({ contract, cases: generateCases(structuredClone(contract)), adapter: productionAdapter });
  const identifiers = first.observations.map((observation) => observation.case_id);

  assert.equal(new Set(identifiers).size, identifiers.length);
  assert.deepEqual(identifiers, second.observations.map((observation) => observation.case_id));
});

test('production adapter has no declared G1-G10 violation over the generated domain', () => {
  const evaluation = evaluateAdapter({ contract, cases: generateCases(contract), adapter: productionAdapter });

  assert.equal(evaluation.adapter_id, 'production');
  assert.deepEqual(evaluation.violations, []);
  assert.deepEqual(
    [...new Set(evaluation.observations.map((item) => item.rule_id))],
    ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10'],
  );
});
