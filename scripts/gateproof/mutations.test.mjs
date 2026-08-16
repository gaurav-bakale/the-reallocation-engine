import assert from 'node:assert/strict';
import test from 'node:test';

import { generateCases } from './cases.mjs';
import { loadContract } from './contract.mjs';
import {
  MUTATIONS,
  runMutationChallenge,
  selectCanonicalCounterexample,
} from './mutations.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';

const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
const cases = generateCases(contract);
const context = { contract, cases };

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
  const passThroughAdapter = ({ roles, profile }) => ({ roles: scoreRoles(roles, profile) });
  passThroughAdapter.adapter_id = 'pass-through';
  const passThrough = {
    id: 'pass-through',
    adapter: passThroughAdapter,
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
