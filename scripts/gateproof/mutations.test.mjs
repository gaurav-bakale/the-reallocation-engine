import assert from 'node:assert/strict';
import test from 'node:test';

import { generateCases } from './cases.mjs';
import { loadContract } from './contract.mjs';
import {
  createMutations,
  MUTATIONS,
  runMutationChallenge,
  selectCanonicalCounterexample,
} from './mutations.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';

const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
const cases = generateCases(contract);
const context = { contract, cases };

function productionPassThrough({ roles, profile }) {
  return { roles: scoreRoles(roles, profile) };
}
productionPassThrough.adapter_id = 'pass-through';

function isHarnessError(reason) {
  return (error) => error?.code === 'MUTATION_HARNESS_ERROR' && error?.reason === reason;
}

const expectedKills = new Map([
  ['gate-as-vote', 'G1'],
  ['liveness-ignored', 'G1'],
  ['timeline-ignored', 'G1'],
  ['missing-is-healthy', 'G8'],
  ['invalid-value-clamped', 'G8'],
  ['override-rewrites-machine', 'G7'],
  ['provenance-dropped', 'G6'],
]);

test('every declared mutation is killed by its targeted rule', () => {
  const results = runMutationChallenge(context);

  assert.equal(MUTATIONS.length, expectedKills.size);
  assert.equal(results.length, expectedKills.size);
  assert.deepEqual(results.map((result) => result.mutation_id), [...expectedKills.keys()]);
  for (const result of results) {
    const targetedRule = expectedKills.get(result.mutation_id);
    assert.equal(result.state, 'killed', result.mutation_id);
    assert.ok(result.targeted_rules.includes(targetedRule), result.mutation_id);
    assert.ok(result.violations.some((item) => item.rule_id === targetedRule), result.mutation_id);
    assert.ok(result.counterexample, result.mutation_id);
    assert.equal(result.counterexample.declared_domain, contract.fixture_domain);
    assert.equal(result.counterexample.mutation_id, result.mutation_id);
    assert.equal(typeof result.counterexample.changed_field_count, 'number');
    assert.ok(['named', 'generated'].includes(result.counterexample.fixture_class));
    assert.ok(['boundary', 'interior'].includes(result.counterexample.value_class));
    assert.equal(Object.hasOwn(result.counterexample, 'globally_minimal'), false);
  }
  const overrideMutation = results.find((result) => result.mutation_id === 'override-rewrites-machine');
  assert.equal(overrideMutation.counterexample.case_id, 'G7:closed-gate-override');
  assert.equal(overrideMutation.counterexample.fixture_class, 'named');
  assert.equal(overrideMutation.counterexample.value_class, 'boundary');
});

test('generated relation pairs explicitly declare counterexample classes', () => {
  for (const pair of cases.pairs) {
    assert.ok(['named', 'generated'].includes(pair.fixture_class), pair.pair_id);
    assert.ok(['boundary', 'interior'].includes(pair.value_class), pair.pair_id);
  }
  const closedGateOverride = cases.pairs.find((pair) => pair.pair_id === 'G7:closed-gate-override');
  assert.equal(closedGateOverride.fixture_class, 'named');
  assert.equal(closedGateOverride.value_class, 'boundary');
});

test('every exported mutation adapter directly satisfies Adapter({ roles, profile })', () => {
  const healthyRole = cases.base.find((role) => role.role_id === 'named-ch11-proven-sponsor');

  for (const declaredMutation of MUTATIONS) {
    const output = declaredMutation.adapter({ roles: [structuredClone(healthyRole)], profile: null });
    assert.equal(output.roles.length, 1, declaredMutation.id);
    assert.equal(output.roles[0].role_id, healthyRole.role_id, declaredMutation.id);
  }
});

test('mutation factory binds every public adapter to the supplied validated contract', () => {
  const bound = createMutations(contract);
  const healthyRole = cases.base.find((role) => role.role_id === 'named-ch11-proven-sponsor');

  assert.deepEqual(bound.map((item) => item.id), MUTATIONS.map((item) => item.id));
  for (const declaredMutation of bound) {
    const output = declaredMutation.adapter({ roles: [structuredClone(healthyRole)], profile: null });
    assert.equal(output.roles[0].role_id, healthyRole.role_id, declaredMutation.id);
  }
});

test('canonical counterexamples follow the approved stable ordering', () => {
  const common = {
    rule_id: 'G1',
    case_id: 'synthetic-ordering-witness',
    detail: 'synthetic ordering witness',
    declared_domain: 'synthetic-ordering-domain',
  };
  const candidates = [
    { ...common, changed_field_count: 2, fixture_class: 'named', value_class: 'boundary', role_id: 'a', mutation_id: 'a' },
    { ...common, changed_field_count: 1, fixture_class: 'generated', value_class: 'boundary', role_id: 'a', mutation_id: 'a' },
    { ...common, changed_field_count: 1, fixture_class: 'named', value_class: 'interior', role_id: 'a', mutation_id: 'a' },
    { ...common, changed_field_count: 1, fixture_class: 'named', value_class: 'boundary', role_id: 'b', mutation_id: 'a' },
    { ...common, changed_field_count: 1, fixture_class: 'named', value_class: 'boundary', role_id: 'a', mutation_id: 'b' },
    { ...common, changed_field_count: 1, fixture_class: 'named', value_class: 'boundary', role_id: 'a', mutation_id: 'a' },
  ];

  assert.deepEqual(selectCanonicalCounterexample(candidates), candidates.at(-1));
  assert.equal(selectCanonicalCounterexample([]), null);
});

test('an injected pass-through mutation survives the challenge', () => {
  const passThrough = {
    id: 'pass-through',
    adapter: productionPassThrough,
    targeted_rules: ['G1', 'G8'],
  };

  const results = runMutationChallenge({ ...context, mutations: [passThrough] });

  assert.deepEqual(results, [{
    mutation_id: 'pass-through',
    state: 'survived',
    targeted_rules: ['G1', 'G8'],
    violations: [],
    counterexample: null,
  }]);
});

test('malformed adapter output is a stable harness error, never a semantic kill', () => {
  const malformed = {
    id: 'empty-output',
    adapter: () => ({ roles: [] }),
    targeted_rules: ['G1'],
  };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [malformed] }),
    isHarnessError('INVALID_ADAPTER_OUTPUT'),
  );
});

test('identity-preserving null decisions and empty trace are a harness error, never a semantic kill', () => {
  const nullDecisionAdapter = {
    id: 'null-decisions-empty-trace',
    adapter: ({ roles }) => ({
      roles: roles.map((role) => ({
        role_id: role.role_id,
        composite: null,
        machine_recommendation: null,
        recommendation: null,
        override: null,
        trace: { votes: [], gates: [] },
      })),
    }),
    targeted_rules: ['G1'],
  };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [nullDecisionAdapter] }),
    isHarnessError('INVALID_ADAPTER_OUTPUT'),
  );
});

test('identity-only scored roles are a harness error, never a semantic kill', () => {
  const identityOnlyAdapter = {
    id: 'identity-only',
    adapter: ({ roles }) => ({ roles: roles.map((role) => ({ role_id: role.role_id })) }),
    targeted_rules: ['G1'],
  };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [identityOnlyAdapter] }),
    isHarnessError('INVALID_ADAPTER_OUTPUT'),
  );
});

test('evaluator-internal canonicalization errors become deterministic harness errors', () => {
  const undefinedExtraAdapter = {
    id: 'undefined-extra',
    adapter: ({ roles, profile }) => {
      const output = productionPassThrough({ roles, profile });
      output.roles.forEach((role) => { role.undefined_extra = undefined; });
      return output;
    },
    targeted_rules: ['G5'],
  };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [undefinedExtraAdapter] }),
    (error) => (
      error?.code === 'MUTATION_HARNESS_ERROR'
      && error?.reason === 'EVALUATOR_INTERNAL_ERROR'
      && error?.evaluator_error_code === 'UNSTABLE_ERROR'
      && error?.evaluator_error_name === 'TypeError'
    ),
  );
});

test('an unstable error on only a targeted witness is a harness error, never a semantic kill', () => {
  const unstableOnOverride = {
    id: 'unstable-on-override',
    adapter: ({ roles, profile }) => {
      if (roles.length === 1 && roles[0].override?.reason?.trim()) throw new Error('synthetic adapter crash');
      return productionPassThrough({ roles, profile });
    },
    targeted_rules: ['G7'],
  };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [unstableOnOverride] }),
    isHarnessError('UNSTABLE_ADAPTER_ERROR'),
  );
});

test('a malformed mutation declaration is a stable harness error', () => {
  const malformed = { id: 'missing-adapter', adapter: null, targeted_rules: ['G1'] };

  assert.throws(
    () => runMutationChallenge({ ...context, mutations: [malformed] }),
    isHarnessError('INVALID_MUTATION_DECLARATION'),
  );
});

test('missing targeted witnesses are a stable harness error, never a production pass-through kill', () => {
  const missingG1Cases = {
    ...cases,
    pairs: cases.pairs.filter((pair) => pair.relation_id !== 'G1'),
  };
  const passThrough = {
    id: 'pass-through',
    adapter: productionPassThrough,
    targeted_rules: ['G1'],
  };

  assert.throws(
    () => runMutationChallenge({ contract, cases: missingG1Cases, mutations: [passThrough] }),
    isHarnessError('MISSING_TARGET_WITNESS'),
  );
});
