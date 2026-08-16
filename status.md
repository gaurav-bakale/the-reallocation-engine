---
project: the-reallocation-engine
status: active
updated: 2026-08-16
canonical: [SNICKERDOODLE.md, DOMAIN.md, AGENTS.md, outline.md, book.md, chapters/]
next:
  - "Complete named-human adequacy review of GateProof v1.1 run 20260816T154303.961Z-37ad6205-0ab68b72-b51c7c64; keep its recipe/card DRAFT until attestation and obtain approval before any external PR"
  - "Attest adequacy of the honest run (review reports/generated/oferta-2026-06-14.md) to promote `oferta` past DRAFT (gap #4)"
  - "Confirm the scorer [VERIFY] defaults (role_quality weight, Consider-band floor) vs docs/search-profile-design.md"
blocked_by: null
---

# Status — The Reallocation Engine

_Read this first for current state._ `DOMAIN.md` = what the repo **is**; `logs/RUN_LOG.md` = the full **history**; this file = **where we are now and what's next**.

## Where things stand
- **Manuscript:** 21 chapter files drafted (`chapters/00`–`99`), introduction through back matter.
- **Pipeline (runnable today):** SEC Form D, BLS/O*NET extracts, ATS scan/liveness, resumes → PDF, the Ch.11 Bayesian role scorer (`npm run score`), plus `npm run doctor` and `npm run verify`.
- **GateProof (v1.1 machine review passed; human gate open):** `npm run gateproof` is the no-write hard-gate contract check; `npm run gateproof:audit` is the evidence-writing mutation challenge. Run `20260816T154303.961Z-37ad6205-0ab68b72-b51c7c64` and its JSON/Markdown pair are complete, reconciled, and the current human-review candidate. The first v1.0.0 evidence pair remains immutable historical evidence. Named-human adequacy attestation and external PR approval remain open; the recipe/card remain `DRAFT` with null lifecycle gates.
- **Context architecture:** root `AGENTS.md`/`CLAUDE.md` compile from `instructions/` modules; `.claude/` hooks (archive-guard + conformance) and a CI drift-guard are in place.
- **Data:** full SEC/BLS datasets are gitignored; small samples are shipped — see `DATA.md`.
- **Recipes:** the doctor reports 47 tracked Markdown recipe surfaces with lifecycle frontmatter: 46 `DRAFT` and 1 `RUNNABLE-SAMPLE`. The GateProof recipe and card are both `DRAFT`.

## The one thing that matters next
**Attest the honest run (gap #4).** The first gated, logged run is done — `oferta` (Ch.11 scorer) ran clean in sample mode and reproduces the book (see `reports/generated/oferta-2026-06-14.md`). The only thing left is *your* adequacy attestation, which promotes `oferta` past `DRAFT`.

For GateProof, the prediction-locked v1.1 audit, evidence reconciliation, deliberate mutation challenge, and machine review are complete for run `20260816T154303.961Z-37ad6205-0ab68b72-b51c7c64`. The next gate is named-human adequacy review and attestation; external PR approval is a separate later gate. The historical v1.0.0 pair remains immutable but cannot attest the changed verifier.

## Open questions / decisions pending
- **Run-envelope schema** — defined in `recipes/pipeline.md` (worked sample: `data/examples/run-envelope.json`). The remaining step is wiring the Ch.7–10 feeds to *emit* it, tied to the honest run.
- **Scorer `[VERIFY]` defaults — checked:** neither Ch.11 nor the SDD pins them (confirmed unpinned). Open *authorial* call: `role_quality: 0.0` drops the Ch.9 role-quality signal from the composite — decide whether it should carry weight (and renormalise) before real decisions.

## Recently done (2026-06-14)
- Decluttered the root; dual-licensed (MIT code / CC BY 4.0 book); set up large-file handling (samples + gitignore + a pre-commit size guard, documented in `DATA.md`); added the CLI-agnostic AI tooling guide and a repo audit under `docs/`; reconciled agentic "skill" → "recipe" across the manuscript (gap #7); defined the pipeline run-envelope schema; verified the scorer [VERIFY] weights — confirmed unpinned by Ch.11 and the SDD (#3); executed the first gated, logged honest run (#4, sample mode — awaiting your adequacy attestation).

## INFO 7375 Setup Exercise — DONE (2026-06-25)
- **Done:** personal `search/` layer built and completed (freelance-framed) — `search/resume.json` (attested, 3 corrections), `search/profile.yml` (budget 200 / avail 10), `search/gaps.md` (killed row + own-words rewrite); gitignored `search/private-notes.md`. Privacy guard reconciled (`.gitignore` + `doctor.mjs`) so the sanitized résumé is committable. `logs/RUN_LOG.md` entry + `AI-USE-DISCLOSURE.md` filled. On branch `freelance-gigs`, pushed to fork `main` (`gaurav-bakale/the-reallocation-engine`, HEAD `c897fc0`); `private-notes.md` confirmed not public. Est. ~23–24/25.
- **Remaining (student):** submit the fork link + disclosure on Canvas; confirm the trimmed skills (RLHF/CV/Multimodal) are genuinely undefendable.

_Update this file at the end of each working session: state, decisions, next actions. Keep it short — it's the current-state file, not a log._
