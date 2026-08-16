import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { canonicalJson, sha256, validateContract } from './contract.mjs';

export const BOUNDED_CONCLUSION = 'No declared contract violation was observed over this recorded run domain.';

const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label} must be a nonblank string`);
  return value;
}

function requireArray(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function requireFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
  return value;
}

function cloneCanonical(value) {
  return JSON.parse(canonicalJson(value));
}

function compareRecords(left, right) {
  return canonicalJson(left).localeCompare(canonicalJson(right));
}

function sourceSet(entries, label) {
  const manifest = requireArray(entries, `${label} source manifest`).map((entry, index) => {
    if (!isPlainObject(entry)) throw new TypeError(`${label} source manifest entry ${index} must be an object`);
    const sourcePath = requireString(entry.path, `${label} source path`).replaceAll(path.sep, '/');
    if (path.isAbsolute(sourcePath) || sourcePath === '..' || sourcePath.startsWith('../')) {
      throw new TypeError(`${label} source path must stay relative: ${sourcePath}`);
    }
    if (!SHA256_PATTERN.test(entry.sha256)) throw new TypeError(`${label} source sha256 must be lowercase hexadecimal`);
    return { path: sourcePath, sha256: entry.sha256 };
  }).sort((left, right) => left.path.localeCompare(right.path));
  if (manifest.length === 0) throw new TypeError(`${label} source manifest must not be empty`);
  const paths = manifest.map((entry) => entry.path);
  if (new Set(paths).size !== paths.length) throw new TypeError(`${label} source paths must be unique`);
  return {
    manifest,
    coverage: { denominator: manifest.length, members: paths },
    fingerprint: sha256(manifest),
  };
}

function timestampSlug(timestamp) {
  const parsed = new Date(requireString(timestamp, 'timestamp'));
  if (Number.isNaN(parsed.getTime())) throw new TypeError('timestamp must be a valid UTC timestamp');
  const normalized = parsed.toISOString();
  if (normalized !== timestamp) throw new TypeError('timestamp must be a canonical UTC ISO timestamp');
  return normalized.replaceAll('-', '').replaceAll(':', '').replace('.000', '');
}

function namedCoverage(items, key, label) {
  const members = items.map((item, index) => requireString(item?.[key], `${label}[${index}].${key}`));
  if (new Set(members).size !== members.length) throw new TypeError(`${label} member identifiers must be unique`);
  return { denominator: members.length, members };
}

function buildRelations(contract, evaluation) {
  const observations = requireArray(evaluation.observations, 'evaluation.observations')
    .map((item) => cloneCanonical(item))
    .sort((left, right) => left.rule_id.localeCompare(right.rule_id, undefined, { numeric: true })
      || left.case_id.localeCompare(right.case_id));
  return contract.rules.map((rule) => {
    const stored = observations.filter((item) => item.rule_id === rule.id);
    const members = namedCoverage(stored, 'case_id', `${rule.id} observations`).members;
    const heldMembers = stored.filter((item) => item.status === 'held').map((item) => item.case_id);
    const violatedMembers = stored.filter((item) => item.status !== 'held').map((item) => item.case_id);
    return {
      rule_id: rule.id,
      evidence_level: rule.evidence_level,
      relation: rule.relation,
      observations: stored,
      held: { numerator: heldMembers.length, denominator: stored.length, members: heldMembers },
      violated: { numerator: violatedMembers.length, denominator: stored.length, members: violatedMembers },
      observation_members: members,
    };
  });
}

function buildValidation(evaluation) {
  const observations = requireArray(evaluation.validation_observations, 'evaluation.validation_observations')
    .map((item) => cloneCanonical(item))
    .sort((left, right) => left.validation_class.localeCompare(right.validation_class)
      || left.case_id.localeCompare(right.case_id));
  const classes = [...new Set(observations.map((item) => item.validation_class))].sort().map((validationClass) => {
    const stored = observations.filter((item) => item.validation_class === validationClass);
    const responses = [...new Set(stored.map((item) => item.error_code))].sort();
    return {
      validation_class: validationClass,
      observations: stored,
      exercised: {
        denominator: stored.length,
        members: stored.map((item) => item.case_id),
      },
      responses: { denominator: responses.length, members: responses },
    };
  });
  return {
    observations,
    exercised: {
      denominator: observations.length,
      members: observations.map((item) => item.case_id),
    },
    classes,
  };
}

function buildMutations(mutationResults) {
  const results = requireArray(mutationResults, 'mutation_results')
    .map((item) => cloneCanonical(item))
    .sort((left, right) => left.mutation_id.localeCompare(right.mutation_id));
  namedCoverage(results, 'mutation_id', 'mutation_results');
  for (const result of results) {
    if (!['killed', 'survived'].includes(result.state)) {
      throw new TypeError(`mutation ${result.mutation_id} has unknown state: ${result.state}`);
    }
  }
  const members = results.filter((item) => item.state === 'killed').map((item) => item.mutation_id);
  const survivors = results.filter((item) => item.state === 'survived').map((item) => item.mutation_id);
  return {
    results,
    summary: { numerator: members.length, denominator: results.length, members, survivors },
  };
}

function normalizeGit(git) {
  if (!isPlainObject(git)) throw new TypeError('git metadata must be an object');
  if (git.available === false) {
    return {
      available: false,
      commit: null,
      tracked_worktree_state: 'unavailable',
      changed_paths: [],
      reason: requireString(git.reason, 'git unavailable reason'),
    };
  }
  if (git.available !== true) throw new TypeError('git.available must be boolean');
  const changedPaths = requireArray(git.changed_paths, 'git.changed_paths')
    .map((item) => requireString(item, 'git changed path'))
    .sort();
  return {
    available: true,
    commit: requireString(git.commit, 'git.commit'),
    tracked_worktree_state: requireString(git.tracked_worktree_state, 'git.tracked_worktree_state'),
    changed_paths: changedPaths,
  };
}

function buildCaseDefinition(cases) {
  if (!isPlainObject(cases) || !isPlainObject(cases.definition)) {
    throw new TypeError('cases must contain a definition object');
  }
  const base = requireArray(cases.base, 'cases.base');
  const pairs = requireArray(cases.pairs, 'cases.pairs');
  const baseCoverage = namedCoverage(base, 'role_id', 'cases.base');
  const pairCoverage = namedCoverage(pairs, 'pair_id', 'cases.pairs');
  requireString(cases.definition.fingerprint, 'cases.definition.fingerprint');
  return {
    definition: cloneCanonical(cases.definition),
    base_domain: baseCoverage,
    relation_domain: pairCoverage,
  };
}

/** Build a deterministic machine evidence envelope from stored run observations. */
export function buildEvidence(context) {
  if (!isPlainObject(context)) throw new TypeError('context must be an object');
  const contract = validateContract(context.contract);
  if (!isPlainObject(context.source_sets)) throw new TypeError('source_sets must be an object');
  if (!isPlainObject(context.evaluation)) throw new TypeError('evaluation must be an object');
  if (!isPlainObject(context.environment)) throw new TypeError('environment must be an object');
  const productionSources = sourceSet(context.source_sets.production, 'production');
  const verifierSources = sourceSet(context.source_sets.verifier, 'verifier');
  const fingerprints = {
    contract: sha256(contract),
    production_source_set: productionSources.fingerprint,
    verifier_source_set: verifierSources.fingerprint,
    implementation_snapshot: sha256(contract.implementation_snapshot),
    fixture_domain: sha256(contract.fixture_domain),
    generated_case_definition: requireString(context.cases?.definition?.fingerprint, 'cases.definition.fingerprint'),
  };
  const timestamp = requireString(context.timestamp, 'timestamp');
  const runId = `${timestampSlug(timestamp)}-${fingerprints.contract.slice(0, 8)}-${fingerprints.production_source_set.slice(0, 8)}`;
  const relations = buildRelations(contract, context.evaluation);
  const validation = buildValidation(context.evaluation);
  const mutations = buildMutations(context.mutation_results);
  const counterexamples = mutations.results
    .filter((result) => result.counterexample !== null && result.counterexample !== undefined)
    .map((result) => cloneCanonical(result.counterexample))
    .sort(compareRecords);
  const warnings = requireArray(context.warnings, 'warnings').map((item) => requireString(item, 'warning'));
  const untestedAreas = requireArray(context.untested_areas, 'untested_areas')
    .map((item) => requireString(item, 'untested area'));
  const adapterErrors = requireArray(context.evaluation.adapter_errors, 'evaluation.adapter_errors')
    .map((item) => cloneCanonical(item)).sort(compareRecords);
  const violations = requireArray(context.evaluation.violations, 'evaluation.violations')
    .map((item) => cloneCanonical(item)).sort(compareRecords);
  const traceRelation = relations.find((relation) => relation.rule_id === 'G9');
  return {
    schema_version: 'gateproof-evidence.v1',
    run_id: runId,
    command_mode: requireString(context.mode, 'mode'),
    timestamp,
    contract: cloneCanonical(contract),
    fingerprints,
    source_sets: { production: productionSources, verifier: verifierSources },
    case_definition: buildCaseDefinition(context.cases),
    adapter_id: requireString(context.evaluation.adapter_id, 'evaluation.adapter_id'),
    relations,
    validation,
    violations,
    adapter_errors: adapterErrors,
    mutations,
    counterexamples,
    trace_reconciliation: {
      tolerance: requireFiniteNumber(context.trace_tolerance, 'trace_tolerance'),
      held: traceRelation?.held ?? { numerator: 0, denominator: 0, members: [] },
      violated: traceRelation?.violated ?? { numerator: 0, denominator: 0, members: [] },
      observation_members: traceRelation?.observation_members ?? [],
    },
    environment: {
      node_version: requireString(context.environment.node_version, 'environment.node_version'),
      platform: requireString(context.environment.platform, 'environment.platform'),
      arch: requireString(context.environment.arch, 'environment.arch'),
    },
    git: normalizeGit(context.git),
    options: cloneCanonical(context.options),
    warnings,
    stop_condition: requireString(context.stop_condition, 'stop_condition'),
    exit_code: context.exit_code,
    untested_areas: untestedAreas,
    human_attestation: { status: 'not-recorded', owner: 'named-human' },
    conclusion: BOUNDED_CONCLUSION,
  };
}

function markdownCell(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('`', '\\`').replaceAll('\n', ' ');
}

function members(values) {
  return values.length ? values.join(', ') : '(none)';
}

function sourceManifestSection(title, sourceSetRecord) {
  return [
    `### ${title}`,
    '',
    `Files recorded: ${sourceSetRecord.coverage.denominator} (${members(sourceSetRecord.coverage.members)})`,
    '',
    '| Path | SHA-256 |',
    '|---|---|',
    ...sourceSetRecord.manifest.map((entry) => `| ${markdownCell(entry.path)} | \`${entry.sha256}\` |`),
    '',
  ];
}

/** Render the machine envelope as a bounded, reviewer-readable assurance case. */
export function renderAssuranceCase(envelope) {
  if (!isPlainObject(envelope)) throw new TypeError('envelope must be an object');
  const snapshot = envelope.contract.implementation_snapshot;
  const lines = [
    '# GateProof assurance case',
    '',
    '## Recorded run',
    '',
    `- Run ID: \`${envelope.run_id}\``,
    `- Timestamp: \`${envelope.timestamp}\``,
    `- Command mode: \`${envelope.command_mode}\``,
    `- Stop condition: \`${envelope.stop_condition}\` (exit ${envelope.exit_code})`,
    `- Contract: \`${envelope.contract.contract_id}\` v\`${envelope.contract.contract_version}\``,
    `- Fixture domain: \`${envelope.contract.fixture_domain}\``,
    '',
    'This report records finite observations against the declared GateProof contract. Supplied evidence truth and human judgment remain outside this run.',
    '',
    '## Implementation snapshot',
    '',
    `- Snapshot contract version: \`${snapshot.contract_version}\``,
    `- Weights: ${Object.entries(snapshot.weights).map(([name, value]) => `${name}=\`${value}\``).join(', ')}`,
    `- Apply threshold: \`${snapshot.apply_threshold}\``,
    `- Consider floor: \`${snapshot.consider_floor}\``,
    `- Gate zero: \`${snapshot.gate_zero}\``,
    `- Unsettled fields: ${members(snapshot.unsettled)}`,
    '',
    '## Recorded case definition',
    '',
    `- Definition fingerprint: \`${envelope.case_definition.definition.fingerprint}\``,
    `- Base roles recorded: ${envelope.case_definition.base_domain.denominator} (${members(envelope.case_definition.base_domain.members)})`,
    `- Relation pairs recorded: ${envelope.case_definition.relation_domain.denominator} (${members(envelope.case_definition.relation_domain.members)})`,
    '',
    '## Claim, evidence, and limit',
    '',
    '| Claim | Evidence | Explicit limit |',
    '|---|---|---|',
    '| Supplied hard gates controlled decisions | G1, G2, G3 observations | Does not establish that supplied gate values were true |',
    '| Invalid evidence did not become a recommendation | G8 cases | Tests only declared invalid classes |',
    '| Arithmetic and trace labels survived computation | G6 and G9 | Does not authenticate the named records |',
    '| The verifier detected targeted regressions | Named mutation outcomes and counterexamples | Does not prove detection of every possible bug |',
    '| The run can be replayed | Contract, source, fixture, and environment fingerprints | Other environments may expose untested behavior |',
    '',
    '## Relation observations',
    '',
    '| Relation | Evidence level | Held | Named observation members |',
    '|---|---|---:|---|',
    ...envelope.relations.map((relation) => (
      `| ${markdownCell(relation.rule_id)} — ${markdownCell(relation.relation)} | ${markdownCell(relation.evidence_level)} | ${relation.held.numerator}/${relation.held.denominator} | ${markdownCell(members(relation.observation_members))} |`
    )),
    '',
    '## Validation observations',
    '',
    `Validation cases exercised: ${envelope.validation.exercised.denominator} (${members(envelope.validation.exercised.members)})`,
    '',
    '| Class | Observations | Named case members | Observed responses |',
    '|---|---:|---|---|',
    ...envelope.validation.classes.map((item) => (
      `| ${markdownCell(item.validation_class)} | ${item.exercised.denominator} | ${markdownCell(members(item.exercised.members))} | ${markdownCell(members(item.responses.members))} |`
    )),
    '',
    '## Trace reconciliation',
    '',
    `- Trace observations held: ${envelope.trace_reconciliation.held.numerator}/${envelope.trace_reconciliation.held.denominator} (${members(envelope.trace_reconciliation.observation_members)})`,
    `- Trace reconciliation tolerance: \`${envelope.trace_reconciliation.tolerance}\``,
    '',
    '## Mutation challenge',
    '',
    `Mutations caught: ${envelope.mutations.summary.numerator}/${envelope.mutations.summary.denominator} (${members(envelope.mutations.summary.members)})`,
    '',
    `Survivors: ${members(envelope.mutations.summary.survivors)}`,
    '',
    '| Mutation | State | Targeted rules |',
    '|---|---|---|',
    ...envelope.mutations.results.map((result) => (
      `| ${markdownCell(result.mutation_id)} | ${markdownCell(result.state)} | ${markdownCell(members(result.targeted_rules))} |`
    )),
    '',
    '## Canonical counterexamples',
    '',
    ...(envelope.counterexamples.length ? envelope.counterexamples.map((item) => (
      `- \`${item.mutation_id}\`: \`${item.case_id}\` (${item.fixture_class}, ${item.value_class}; declared domain \`${item.declared_domain}\`)`
    )) : ['- None recorded.']),
    '',
    '## Verified-versus-inferred boundary',
    '',
    '| Output or claim | Classification | Basis |',
    '|---|---|---|',
    '| Contract rules | Human-approved policy input | Versioned contract |',
    '| Synthetic and transformed factors | Synthetic or script-generated input | Stored fixtures and deterministic generator |',
    '| Composite and machine recommendation | Script output | Production scorer observation |',
    '| Contract-relation outcome | Script output | Independent evaluator observation |',
    '| Mutation outcome and counterexample | Script output | Isolated mutation challenge |',
    '| Fingerprints and counts | Script output | Stored manifests and observation arrays |',
    '| Carried source labels | Fixture-supplied metadata | Presence and preservation checked; authenticity not checked |',
    '| Real posting liveness | Not tested here | Requires external ATS evidence |',
    '| Legal correctness of a real timeline | Not tested here | Requires authoritative records and qualified human interpretation |',
    '',
    '## Fingerprints',
    '',
    ...Object.entries(envelope.fingerprints).map(([name, fingerprint]) => `- ${name}: \`${fingerprint}\``),
    '',
    ...sourceManifestSection('Production source manifest', envelope.source_sets.production),
    ...sourceManifestSection('Verifier source manifest', envelope.source_sets.verifier),
    '## Environment and Git',
    '',
    `- Node: \`${envelope.environment.node_version}\``,
    `- Platform: \`${envelope.environment.platform}\` / \`${envelope.environment.arch}\``,
  ];
  if (envelope.git.available) {
    lines.push(
      `- Git commit: \`${envelope.git.commit}\``,
      `- Git tracked-worktree state: \`${envelope.git.tracked_worktree_state}\``,
      `- Git changed paths: ${members(envelope.git.changed_paths)}`,
    );
  } else {
    lines.push(`- Git: unavailable (${envelope.git.reason})`);
  }
  lines.push(
    '',
    '## Warnings',
    '',
    ...(envelope.warnings.length ? envelope.warnings.map((item) => `- ${item}`) : ['- None recorded.']),
    '',
    '## Untested areas',
    '',
    ...(envelope.untested_areas.length ? envelope.untested_areas.map((item) => `- ${item}`) : ['- None recorded.']),
    '',
    '## Human attestation',
    '',
    `Human attestation: \`${envelope.human_attestation.status}\` (owner: \`${envelope.human_attestation.owner}\`).`,
    '',
    '## Bounded conclusion',
    '',
    envelope.conclusion,
    '',
  );
  return lines.join('\n');
}

function harnessError(reason, cause = undefined) {
  const error = new Error(`GateProof evidence harness error: ${reason}`, cause ? { cause } : undefined);
  error.code = 'HARNESS_ERROR';
  error.reason = reason;
  return error;
}

function verifyEnvelopeIntegrity(envelope) {
  if (!isPlainObject(envelope) || envelope.conclusion !== BOUNDED_CONCLUSION) {
    throw harnessError('INVALID_ENVELOPE');
  }
  const expected = {
    contract: sha256(envelope.contract),
    production_source_set: sha256(envelope.source_sets.production.manifest),
    verifier_source_set: sha256(envelope.source_sets.verifier.manifest),
    implementation_snapshot: sha256(envelope.contract.implementation_snapshot),
    fixture_domain: sha256(envelope.contract.fixture_domain),
    generated_case_definition: envelope.case_definition.definition.fingerprint,
  };
  if (canonicalJson(expected) !== canonicalJson(envelope.fingerprints)) {
    throw harnessError('FINGERPRINT_MISMATCH');
  }
  const expectedRunId = `${timestampSlug(envelope.timestamp)}-${expected.contract.slice(0, 8)}-${expected.production_source_set.slice(0, 8)}`;
  if (envelope.run_id !== expectedRunId) throw harnessError('RUN_ID_MISMATCH');
  for (const relation of envelope.relations) {
    const memberIds = relation.observations.map((item) => item.case_id);
    const heldMembers = relation.observations.filter((item) => item.status === 'held').map((item) => item.case_id);
    if (canonicalJson(memberIds) !== canonicalJson(relation.observation_members)
      || canonicalJson(heldMembers) !== canonicalJson(relation.held.members)
      || relation.held.numerator !== heldMembers.length
      || relation.held.denominator !== relation.observations.length) {
      throw harnessError('RELATION_COUNT_MISMATCH');
    }
  }
  const killed = envelope.mutations.results.filter((item) => item.state === 'killed').map((item) => item.mutation_id);
  const survivors = envelope.mutations.results.filter((item) => item.state === 'survived').map((item) => item.mutation_id);
  if (canonicalJson(killed) !== canonicalJson(envelope.mutations.summary.members)
    || canonicalJson(survivors) !== canonicalJson(envelope.mutations.summary.survivors)
    || envelope.mutations.summary.numerator !== killed.length
    || envelope.mutations.summary.denominator !== envelope.mutations.results.length) {
    throw harnessError('MUTATION_COUNT_MISMATCH');
  }
}

function verifyPairAgreement(envelope, jsonText, markdown) {
  let stored;
  try {
    stored = JSON.parse(jsonText);
  } catch (error) {
    throw harnessError('JSON_REOPEN_MISMATCH', error);
  }
  verifyEnvelopeIntegrity(stored);
  if (stored.run_id !== envelope.run_id || stored.conclusion !== envelope.conclusion) {
    throw harnessError('PAIR_IDENTITY_MISMATCH');
  }
  const requiredMarkdownValues = [stored.run_id, stored.conclusion, ...Object.values(stored.fingerprints)];
  if (requiredMarkdownValues.some((value) => !markdown.includes(value))) {
    throw harnessError('PAIR_FINGERPRINT_MISMATCH');
  }
  for (const relation of stored.relations) {
    const summary = `${relation.held.numerator}/${relation.held.denominator}`;
    if (!markdown.includes(summary) || relation.observation_members.some((member) => !markdown.includes(member))) {
      throw harnessError('PAIR_RELATION_MISMATCH');
    }
  }
  for (const mutation of stored.mutations.results) {
    if (!markdown.includes(mutation.mutation_id) || !markdown.includes(mutation.state)) {
      throw harnessError('PAIR_MUTATION_MISMATCH');
    }
  }
}

/** Atomically publish a no-overwrite JSON/Markdown evidence pair. */
export function writeEvidencePair(envelope, { logsDir, reportsDir }) {
  const createdPaths = new Set();
  try {
    verifyEnvelopeIntegrity(envelope);
    requireString(logsDir, 'logsDir');
    requireString(reportsDir, 'reportsDir');
    const jsonPath = path.join(logsDir, `gateproof-${envelope.run_id}.json`);
    const markdownPath = path.join(reportsDir, `gateproof-${envelope.run_id}.md`);
    if (fs.existsSync(jsonPath) || fs.existsSync(markdownPath)) throw harnessError('OUTPUT_COLLISION');

    const token = `${process.pid}-${randomUUID()}`;
    const jsonTemp = path.join(logsDir, `.gateproof-${envelope.run_id}-${token}.json.tmp`);
    const markdownTemp = path.join(reportsDir, `.gateproof-${envelope.run_id}-${token}.md.tmp`);
    const jsonText = `${JSON.stringify(envelope, null, 2)}\n`;
    const markdown = renderAssuranceCase(envelope);

    fs.writeFileSync(jsonTemp, jsonText, { encoding: 'utf8', flag: 'wx' });
    createdPaths.add(jsonTemp);
    fs.writeFileSync(markdownTemp, markdown, { encoding: 'utf8', flag: 'wx' });
    createdPaths.add(markdownTemp);

    for (const finalPath of [jsonPath, markdownPath]) {
      const descriptor = fs.openSync(finalPath, 'wx');
      fs.closeSync(descriptor);
      createdPaths.add(finalPath);
    }

    fs.renameSync(jsonTemp, jsonPath);
    createdPaths.delete(jsonTemp);
    fs.renameSync(markdownTemp, markdownPath);
    createdPaths.delete(markdownTemp);

    const reopenedJson = fs.readFileSync(jsonPath, 'utf8');
    const reopenedMarkdown = fs.readFileSync(markdownPath, 'utf8');
    verifyPairAgreement(envelope, reopenedJson, reopenedMarkdown);

    createdPaths.clear();
    return { jsonPath, markdownPath };
  } catch (error) {
    const cleanupErrors = [];
    for (const createdPath of [...createdPaths].reverse()) {
      try {
        if (fs.existsSync(createdPath) && fs.statSync(createdPath).isFile()) fs.unlinkSync(createdPath);
      } catch (cleanupError) {
        cleanupErrors.push({ path: createdPath, message: cleanupError.message });
      }
    }
    const result = error?.code === 'HARNESS_ERROR' ? error : harnessError('PAIR_WRITE_FAILED', error);
    if (cleanupErrors.length) result.cleanup_errors = cleanupErrors;
    throw result;
  }
}
