---
status: DRAFT
todos_open: 0
last_gate: null
attestation: null
recipe_version: 0.1.0
contract_version: 1.1.0
---

# GateProof — Independent Assurance for Hard-Gated Decisions

## Executive Summary

GateProof checks whether the production role scorer honors the versioned hard-gate contract for a finite, synthetic, recorded domain. It treats liveness and visa timeline as gates, exercises the scorer through black-box relations, and separately checks an exact seven-member below/at/above recommendation domain against the unsettled implementation snapshot. Expected composites, recommendations, and held/violated statuses are independently derived from the contract snapshot rather than accepted from the scorer, worker, case input, or evidence envelope. GateProof also challenges the verifier with isolated faulty adapters and records one machine JSON view plus one human Markdown view. It does not establish that supplied factors are true, endorse snapshot thresholds as correct policy, interpret immigration law, or make the human adequacy decision.

## Required Reads

Read these in order before running GateProof:

1. `SNICKERDOODLE.md` for the verification stack, hard gates, lifecycle, and logging rules.
2. `DOMAIN.md` and `_MANIFEST.md` for the current repository surface and private-data boundaries.
3. `recipes/contracts/role-scorer-gates.v1.json` for the normative contract and unsettled implementation-snapshot fields.
4. `recipes/gateproof.card.md` for the human-facing guarantees, limits, outputs, and failure modes.
5. `scripts/gateproof/cli.mjs` only when diagnosing orchestration or exit behavior; stored commands remain the normal interface.

Use only the stored contract and fictional fixtures. Do not read `data/ats/`, `private/`, résumé artifacts, or credentials for this workflow.

## Phase Gates

| Gate | Test | Failure path |
|---|---|---|
| Contract and linked-version gate | Run `npm run gateproof`; contract, scorer snapshot, fixture domain, recipe, and card must all report contract version `1.1.0`. | Stop on exit 2 or 5. Record the mismatch in `logs/RUN_LOG.md`; a named human decides whether the contract and linked artifacts should change together. |
| No-write production gate | Run `npm run gateproof`; it must finish with exit 0 and leave the complete repository tree unchanged. | Stop on any nonzero exit or observed write. Preserve the failure evidence available in the terminal and log the blocker; do not continue to the audit command. |
| Audit evidence gate | After the no-write gate clears, run `npm run gateproof:audit`; it must create exactly one no-overwrite JSON/Markdown pair with matching run identity and exit 0. | Stop on any nonzero exit, collision, missing artifact, mutation survivor, or harness error. Keep any valid failed-run pair unchanged and log its stop condition. |
| Two-customer agreement gate | Compare the JSON envelope and Markdown assurance case for run ID, contract/source/case fingerprints, relation outcomes, snapshot-classification members/counts/status, validation responses, mutation members, stop condition, and explicit limits. | Stop if either view is absent or disagrees. Treat the pair as unreviewable and record the discrepancy; do not infer missing values. |
| Human adequacy gate | A named human reads the assurance case, reviews at least one deliberate break, and records the Snickerdoodle attestation bound to this recipe version and run ID. | Keep this recipe `DRAFT` with `last_gate: null` and `attestation: null` until that record exists. Machines and agents cannot clear this gate. |

## Primary Stored Tools

| Path | Responsibility |
|---|---|
| `recipes/contracts/role-scorer-gates.v1.json` | Human-reviewed policy contract, evidence levels, gate domains, implementation snapshot, and linked artifacts; `scripts/gateproof/contract.mjs` independently derives the exact snapshot-classification registry and expected results. |
| `scripts/score/role-scorer-core.mjs` | Production scorer under test; not the policy oracle. |
| `scripts/gateproof/cases.mjs` | Deterministic fictional relation domain plus a separate implementation-snapshot classification domain. |
| `scripts/gateproof/invariants.mjs` | Independent black-box evaluators G1–G10. |
| `scripts/gateproof/mutations.mjs` | Isolated faulty adapters used only to challenge verifier sensitivity. |
| `scripts/gateproof/audit.mjs` | Strict evidence construction, integrity verification, and bounded human rendering. |
| `scripts/gateproof/cli.mjs` and `scripts/gateproof/worker.mjs` | Stable exits, fresh-process execution, no-write enforcement, and no-overwrite publication. |
| `scripts/gateproof/*.test.mjs` and `scripts/score/role-scorer.test.mjs` | Stored regression, contract, relation, mutation, evidence, CLI, and compatibility tests. |

## Workflow

1. Confirm the required reads and contract version are current.
2. Run `npm run test:gateproof`. Stop if any test fails.
3. Run `npm run gateproof`. This is the fast production check and must not write generated evidence.
4. Read the bounded terminal summary, including the separate snapshot-classification line. Exit 0 means only that no declared contract violation was observed over that recorded check domain.
5. For an authorized evidence-writing run, run `npm run gateproof:audit` once. Never remove or overwrite a prior pair to force a rerun with the same identity.
6. Open the generated Markdown assurance case first, then reconcile it against the paired JSON envelope.
7. Record the command, exact exit, paths, observed stop condition, and unresolved limits in `logs/RUN_LOG.md`.
8. Stop for the named-human adequacy gate. A later lifecycle change must cite the attestation record and this exact recipe version.

## Output Contract

The no-write command emits only a bounded terminal summary. It creates no report, log, cache, or temporary path in the repository.

The audit command may create exactly this pair without overwriting an existing path:

- Machine record: `logs/gateproof-<run-id>.json`
- Human view: `reports/generated/gateproof-<run-id>.md`

Both files must agree on run ID, command mode, timestamps, contract and source fingerprints, generated case definition, recorded relation members, separate snapshot-classification observations and summaries, validation members, mutation members and outcomes, stop condition, exit code, untested areas, and absence of machine-created human attestation. Construction, rendering, pair verification, and worker-parent reconciliation each require the complete normative seven-member snapshot domain and rederive its expectations and statuses. The strongest permitted clean conclusion is: “No declared contract violation was observed over this recorded run domain.”

Publication stages and prevalidates both views, uses no-overwrite final paths, and rolls back caught copy failures. The final JSON and Markdown paths are in different directories, however, so an abrupt process, operating-system, or power death between the two final path creations can leave one final file. Treat that as a harness failure requiring human recovery; never delete or overwrite the surviving artifact to manufacture a pair.

Any later human record belongs at `logs/attestations/gateproof-<run-id>.md` and must follow the attestation format in `SNICKERDOODLE.md`. GateProof does not create that record.

## Verification Checks

| Check | Command | Required observation |
|---|---|---|
| GateProof tests | `npm run test:gateproof` | Process exits 0 with no failed tests. |
| Fast no-write gate | `npm run gateproof` | Process exits 0, prints the bounded conclusion once, and leaves the repository tree unchanged. |
| Snapshot boundaries | `npm run gateproof` | Prints 7 separate implementation-snapshot observations with 0 violations: below/at/above Consider and Apply plus the declared soft-timeline asymmetry. This is conformance to the snapshot, not policy endorsement. |
| Recipe/card drift | `node --test scripts/gateproof/contract.test.mjs` | Real recipe and card frontmatter agree with contract version `1.1.0`; an injected mismatch is detected. |
| Repository conformance | `node scripts/conformance.mjs recipes scripts DOMAIN.md status.md logs/RUN_LOG.md` | Process exits 0. |
| Repository doctor | `npm run doctor` | Process exits 0; privacy and command-target checks remain clear. |
| Full verification | `npm run verify` | Process exits 0 and includes the no-write GateProof gate. |

## Logging Rules

Append meaningful runs to `logs/RUN_LOG.md`; never rewrite prior evidence. Name the date, recipe/version, contract path/version, command, exact exit, generated paths, observed stop condition, and open human gate. Report only values computed by stored scripts, with their denominators or named members where applicable. Label synthetic inputs, script outputs, supplied metadata, and human judgments distinctly. Include no personal application data, contacts, credentials, or unverified real-world claims.

Use this shape:

```markdown
## <date> — GateProof <run kind>

- **Recipe and contract:** `recipes/gateproof.md` v0.1.0; `recipes/contracts/role-scorer-gates.v1.json` v1.1.0.
- **Command and exit:** `<stored command>`; exit `<observed exit>` / `<observed stop condition>`.
- **Artifacts:** `<exact generated paths or none>`.
- **Observed evidence:** `<script-produced members and denominators>`.
- **Open human gate:** `<named reviewer and attestation state>`.
```

## Stop Conditions

- Stop on exit 2 (`INVALID_INPUT`): contract, fixture, or role evidence is malformed or outside the declared domain.
- Stop on exit 3 (`CONTRACT_VIOLATION`): production output violated a declared relation.
- Stop on exit 4 (`MUTATION_SURVIVED`): a declared faulty adapter escaped detection or mutation coverage was incomplete.
- Stop on exit 5 (`CONTRACT_DRIFT`): contract, implementation snapshot, fixture domain, recipe, or card versions disagree.
- Stop on exit 6 (`HARNESS_ERROR`): GateProof could not complete or publish its own work reliably.
- Stop if any separate implementation-snapshot classification observation is violated or missing.
- Stop if the no-write command changes any repository path, or if the audit creates an unexpected, partial, overwritten, or disagreeing artifact.
- Stop if source files or the contract change during a run.
- Stop if a report implies universal correctness, safety, legal validity, authentic upstream evidence, exhaustive coverage, or completed human review.
- Stop before any lifecycle promotion until a named human records the required attestation.
