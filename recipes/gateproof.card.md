---
status: DRAFT
todos_open: 0
last_gate: null
attestation: null
recipe_version: 0.1.0
contract_version: 1.1.0
---

# GateProof Operator Card

## Purpose

GateProof is a local assurance check for the Reallocation Engine's production role scorer. It asks a narrow question: over a finite, recorded synthetic domain, did supplied liveness and visa-timeline factors remain hard gates under contract version `1.1.0`?

The operator card is the human view of `recipes/gateproof.md`. The two files remain `DRAFT` with null `last_gate` and `attestation`. The v1.0.0 evidence pair remains immutable historical evidence. Run `20260816T154303.961Z-37ad6205-0ab68b72-b51c7c64` and its JSON/Markdown pair are complete, reconciled, and the current human-review candidate; machine review passed, while named-human adequacy attestation and external PR approval remain open.

## What It Verifies

- Contract, scorer snapshot, fixture-domain, recipe, and card versions agree.
- Exact-zero liveness or timeline gates force a zero composite and a machine `Skip`.
- Stronger votes cannot rescue a role whose hard gate is closed, and lowering a gate cannot improve the decision.
- Below/at/above Consider and Apply outputs, plus the soft-timeline asymmetry, match the declared implementation snapshot in a separate exact seven-observation domain whose expected composites, recommendations, and statuses are independently rederived at every evidence boundary.
- Missing, malformed, non-finite, negative, or above-one gate evidence is rejected without a recommendation.
- Accepted source labels remain present in the trace without changing arithmetic.
- A documented human override remains separate from machine-owned composite, recommendation, reason, and trace.
- Trace arithmetic reconciles independently to the declared contract within the stored tolerance.
- Decision content is deterministic over the declared run inputs.
- In audit mode, every declared faulty adapter is challenged and any survivor blocks a clean result.

## What It Cannot Verify

- Whether a real job posting is live or a supplied liveness factor is true.
- Whether a real visa timeline is legally correct for a person or role.
- Whether a source label authenticates the record it names.
- Whether unsettled weights and thresholds—including the soft-timeline threshold—are good policy choices; snapshot matches establish conformance only.
- Whether every possible input or defect has been covered.
- Whether the evidence is adequate for release; that judgment belongs to a named human after review.

## Dependencies

- Local Node.js and npm; no new GateProof runtime dependency.
- Repository files named by `recipes/contracts/role-scorer-gates.v1.json`.
- Fictional fixtures under `scripts/gateproof/fixtures/`.
- Existing Git metadata when available; content fingerprints remain the reproducibility anchor.
- No network, credentials, model call, `data/ats/`, private applicant data, or external service.

## Commands

| Command | Use | Writes generated evidence? |
|---|---|---|
| `npm run test:gateproof` | Run scorer compatibility, contract, relations, mutation, evidence, and CLI regressions. | No repository evidence pair. |
| `npm run gateproof` | Fast production check used by `npm run verify`. | No; the complete repository tree is checked for change. |
| `npm run gateproof:audit` | Run production checks plus the declared mutation challenge and publish the paired evidence views. | Yes; exactly one no-overwrite JSON/Markdown pair when publication is valid. |

Always run the test command and no-write command before the evidence-writing command. Stop on any nonzero exit.

## Outputs

- Terminal: bounded contract version, production fingerprint prefix, execution context, G1–G10 observation summaries, a separate snapshot-classification summary, mutation states in audit mode, evidence paths when written, and either the bounded conclusion or the stop condition.
- Machine view: `logs/gateproof-<run-id>.json`.
- Human view: `reports/generated/gateproof-<run-id>.md`.
- Human review, when actually completed: `logs/attestations/gateproof-<run-id>.md`.

The JSON and Markdown files are two views of one run. Neither may be silently regenerated, edited into agreement, or substituted for the other.

## Reading Results

Start with the Markdown assurance case. Confirm its run outcome, explicit limits, relation and validation members, all seven snapshot-classification members/counts/status, mutation numerator/denominator and named members, counterexamples, fingerprints, warnings, untested areas, and `not-recorded` human-attestation state. Then open the paired JSON and confirm the same run ID, fingerprints, stop condition, exit code, members, and outcomes.

Publication prevalidates and stages both views and rolls back caught failures, but the final JSON and Markdown live in different directories. Abrupt process, operating-system, or power death between final path creations can leave one final file; stop, preserve it, and require human recovery rather than deleting or overwriting it.

Exit 0 means only: “No declared contract violation was observed over this recorded run domain.” Exit 2 is invalid input; exit 3 is a production contract violation; exit 4 is mutation survival or incomplete mutation coverage; exit 5 is contract drift; exit 6 is a harness failure. A nonzero result is evidence to review, not a reason to rewrite or discard the run.

## Failure Modes

1. **Gate-as-vote regression:** liveness or timeline is added like a soft preference, allowing an attractive but closed role to remain actionable.
2. **One hard gate ignored:** either liveness or timeline disappears from arithmetic or decision logic.
3. **Missing evidence treated as healthy:** absent gate evidence defaults to an open factor and produces a recommendation.
4. **Invalid evidence silently clamped:** malformed, non-finite, negative, or above-one gate evidence is coerced into the accepted range.
5. **Provenance lost or laundered:** a source label is dropped, changed, or presented as authentication when it is only supplied metadata.
6. **Override rewriting the machine result:** a human override replaces machine-owned composite, recommendation, reason, or trace instead of remaining distinguishable.
7. **Contract/recipe/card drift:** policy, implementation snapshot, fixture domain, AI recipe, or human card versions disagree.
8. **Mutation survivor caused by a weak verifier:** an isolated declared faulty adapter escapes its targeted relation, showing that the check is not sensitive enough to that named defect.
9. **Boundary classifier drift:** an exact threshold or the soft-timeline asymmetry is misclassified despite arithmetic relations still holding; the separate snapshot domain must stop the run.
10. **False confidence in the real-world truth of supplied factors:** bounded scorer conformance is mistaken for proof that a posting is live, a timeline is legally correct, a threshold is good policy, or a record is authentic.

## Human Decision Required

A named human must decide whether the stored assurance case is adequate for its intended use. Review both evidence views, reproduce at least one canonical counterexample or deliberate break, compare what was seen with what was expected, list what was not tested, and record anything that broke during testing using the attestation format in `SNICKERDOODLE.md`.

Until that record exists and is bound to the exact run ID and recipe version, keep both this card and the recipe at `DRAFT`; do not populate `last_gate` or `attestation`, and do not represent the lifecycle as promoted.
