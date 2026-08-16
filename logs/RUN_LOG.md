# Recipe Run Log

Human-readable history for recipe-driven work.

Use this file to record what was run, what worked, what failed, and what should
be tested next. Keep entries short. Do not include secrets, real phone numbers,
private emails, or sensitive application notes.

## 2026-06-12 — Wrote Tutorial 00 (Exercise Zero) in full

- **Recipe:** manual
- **Inputs:** `docs/search-profile-design.md` v3, `data/bls/compact/soc_occupation_compact.csv` schema, MYCROFT.md attestation rules
- **Outputs:** `docs/tutorials/00-personal-layer.md` — privacy-first setup (gitignore gate), paste-ready agent prompt (3 tasks with hard stops), resume.json schema with evidence fields and attested timestamp, full 8-question conditional intake tree (visa block only after a "no" at Q4), gaps draft with 3 required student edits (kill a row / rewrite a row / write one startable plan), migration rule, 4 exercises (delete test, inflation hunt, multi-model SOC second opinion, six-hour test), what-can-go-wrong table; index updated to ready
- **Result:** Exercise Zero runnable today in Claude Code with zero new scripts. Extraction-corrections count gives each student a personal fluency-vs-truth measurement on day one.
- **Open issues:** SOC matching quality from free text untested against real student answers; the agent prompt should be re-tested once the config generator lands (Tutorial 01 hand-edit note then changes); per-section attestation flags deliberately omitted in favor of one file-level timestamp — revisit if students attest carelessly.

## 2026-06-12 — Dropped personas for conditional intake; added gaps file + Exercise Zero

- **Recipe:** manual (human design input: don't invent personas, ask for relevant facts — past for resume, future for wants/constraints; generate an editable gaps file; gaps migrate to resume with evidence; this is the first exercise)
- **Inputs:** `docs/search-profile-design.md` v3, `data/bls/compact/soc_occupation_compact.csv` (skill_*_lv / ability_*_lv columns)
- **Outputs:** design doc revised — personas replaced by conditional intake over canonical fields (question tree branches on answers, no labels); new gaps-file section (generated draft from O*NET levels + scanned-posting keyword frequency, human-owned thereafter, regenerate-as-diff, migration-to-resume.json only with evidence); Exercise Zero defined; tutorials index gains Tutorial 00 (planned)
- **Result:** Personal layer is three files with distinct epistemic status: resume.json (attested past), profile.yml (declared future), gaps.md (managed delta). Aspirational resume entries become structurally impossible. Engine extends from application allocator to development allocator (gaps = what to build in the six hours).
- **Open issues:** gap computation quality unknown until tried against a real resume + SOC pair; Tutorial 00 not yet written; intake question tree not yet drafted.

## 2026-06-12 — Added profile metadata + personas to the design

- **Recipe:** manual (human design input: resume facts ≠ search metadata; US citizens shouldn't see visa questions; start with a few personas, add later)
- **Inputs:** `docs/search-profile-design.md` v2
- **Outputs:** new "Profile metadata" section — four starting personas (international student, US new grad, employed-and-quietly-looking, flexible/part-time); two-layer model: canonical profile fields + personas as intake routing/defaults only; scorer weights become a function of profile fields (sponsorship weight ≈ 0 for citizens, timeline gate persona-conditional)
- **Result:** Persona proliferation avoided — combinations are field combinations, not new personas; engine reads fields, never labels. New-persona criterion is evidence-driven (recurring intake combinations the presets serve badly).
- **Open issues:** discretion mechanics for the employed persona (employer-affiliate exclusion list source?); whether persona presets live in data/ as a versioned file (recommended) or in the intake recipe prose.

## 2026-06-12 — Revised profile design: roles-first intake + resume.json layer

- **Recipe:** manual (human design input: never ask for companies; ask what they want to do → SOC codes → suggest companies; resume converted to verified JSON, generated docs derive from it)
- **Inputs:** `docs/search-profile-design.md` v1, `data/bls/compact/soc_occupation_compact.csv`, `scripts/resumes/`
- **Outputs:** design doc revised — 5-step pipeline (intake → SOC resolution with human confirmation gate → generate → review/prune → scan); new resume.json section (upload → extract → field-by-field human attestation → all resume artifacts generated as projections, never rewrites); search/ layout extended; course-project mapping section (student H-1B probability tools and resume-JSON converters are the engine's missing components)
- **Result:** Companies are now an output of the engine, not an input. Resume claims become machine-checkable against attested source fields — verified-data contract extended to the student's own history.
- **Open issues:** unchanged 4 open decisions + new: JSON Resume schema as-is vs extended; where extraction-hallucination checking lives (conformance script vs gate checklist).

## 2026-06-12 — Designed profile-driven config generation

- **Recipe:** manual (triggered by human design question: why does a human hand-edit portals.yml?)
- **Inputs:** `recipes/_profile.template.md`, `scripts/ats/detect-ats.py`, `data/bls/compact/soc_occupation_compact.csv` (alternate_titles columns), `data/80-days-to-stay/`, `scripts/ats/scan.mjs` (REALLOCATION_ENGINE_PORTALS env var)
- **Outputs:** `docs/search-profile-design.md` (intake → search/profile.yml → generated portals.yml with O*NET + curated synonym expansion, evidence-derived company suggestions, gitignored personal `search/` folder); Tutorial 01 Step 1 reframed (hand-editing = looking under the hood, not steady state)
- **Result:** Design connects four existing-but-disconnected pieces: profile template, detect-ats.py, O*NET alternate titles, sponsorship data. Human reads/judges generated config; never writes it.
- **Open issues:** Generator script, synonyms seed file, profile recipe, and `.gitignore` entry not yet built — design awaits approval on 4 open decisions (folder name, intake form, suggestion cap, fate of personal files in data/ats/).

## 2026-06-12 — Verified Greenhouse API liveness; fixed tutorial browser-check step

- **Recipe:** manual (triggered by human observation: `job-boards.greenhouse.io/databricks` redirects to the company careers site; same pattern at Duolingo)
- **Inputs:** `scripts/ats/providers/greenhouse.mjs` (read: provider derives `boards-api.greenhouse.io/v1/boards/<slug>/jobs` and fetches with `redirect: 'error'`); fetched the Databricks and Duolingo API endpoints directly
- **Outputs:** `docs/tutorials/01-first-scan.md` Step 6 rewritten (verify against the API JSON, not the board page, with explanation of the redirect pattern); new what-can-go-wrong row
- **Result:** Both APIs live and serving: Databricks ≈97 KB payload, 100+ postings; Duolingo ≈78 KB, ≈80 postings. The browser redirect is a UI relocation, not an API removal — human-facing board pages increasingly redirect to branded careers sites while the JSON API keeps serving. Scanner unaffected by design (API-only + redirect:'error'). This partially closes the prior open issue "provider fetch not verified": the endpoint is confirmed reachable and serving from this environment's fetch tool, though still not via the scanner process itself.
- **Open issues:** Job counts are approximate (counted from match listings, not a parsed total). If Greenhouse ever moves or gates boards-api, the provider fails loudly (`fetch failed` / redirect error) — correct behavior, but worth a tutorial-02 liveness note. Some companies may genuinely leave Greenhouse; a redirected board page plus a 404 from boards-api is the signature of that case.

## 2026-06-12 — Added tutorials layer (docs/tutorials/)

- **Recipe:** manual
- **Inputs:** `data/ats/portals.example.yml`, `scripts/ats/scan.mjs` (usage header, flags, default paths), `package.json`, MYCROFT.md conventions
- **Outputs:** `docs/tutorials/01-first-scan.md` (full predict→run→inspect→judge→record walkthrough with 6 graduated exercises and a what-can-go-wrong table), `docs/tutorials/README.md` (index; tutorials 02–05 marked planned), `DOMAIN.md` first-win section now points to the tutorial
- **Result:** The first-win command is no longer a bare one-liner; a student can complete the scan loop unassisted. Exercise 6 rehearses the attestation format; exercise 4 teaches the conformance/adequacy boundary by deliberate breakage.
- **Open issues:** Sample output numbers in Step 5 are illustrative (live fetch is blocked in this sandbox — could not capture a real success report). Tutorials 02–05 are titles only. Exercise 4's typo-provider behavior was not executed; the tutorial asks the student to discover it, but an instructor should verify the actual error message once on an unrestricted machine.

## 2026-06-12 — First honest run: BLS extract + ATS scan dry-run

- **Recipe:** manual (pre-recipe verification run under MYCROFT.md contract)
- **Inputs:** `scripts/bls/extract-soc-occupation-table.py` against `data/bls/db-30-2-text/` + `data/bls/oesm24nat/`; `npm run ats:scan -- --dry-run` with `REALLOCATION_ENGINE_PORTALS=data/ats/portals.example.yml`
- **Outputs:** `data/bls/compact/soc_occupation_compact.csv` (1,016 occupations; SHA-256 recorded in audit), `data/bls/bls-audit.md` (962/1,016 = 94.7% matched to OEWS 2024 detailed SOC rows)
- **Result:** BLS extractor runs clean after the `Skills.txt` fix; audit generated and read; CSV schema unchanged (`skill_*` columns intact). ATS scan loaded the example portal config, matched the Greenhouse provider, ran filter/dedup/report logic, and wrote nothing in dry-run mode — machinery verified.
- **Open issues:** ATS scan's live fetch failed in the sandboxed environment (network egress blocked) — provider fetch is **not** verified end-to-end; rerun on an unrestricted machine. BLS extractor was not executed pre-fix, so "failed before fix" is inferred from the missing `Recipes.txt` file, not observed. `playwright`/`sharp` not installed; only `js-yaml`/`glob` were needed for this run.

## 2026-06-12 — Fixed rename-shrapnel bugs; added lifecycle frontmatter

- **Recipe:** manual
- **Inputs:** `scripts/bls/extract-soc-occupation-table.py`, `scripts/ats/analyze-patterns.py`, `scripts/ats/README.md`, 8 core recipe files
- **Outputs:** three one-line fixes (`Recipes.txt`→`Skills.txt`; `modes/RUN_LOG.md`→`logs/RUN_LOG.md` in script and README; audit prose "recipe Level scores"→"skill Level scores"); MYCROFT.md lifecycle frontmatter added to `_shared` (type: contract) and `scan`, `pipeline`, `oferta`, `tracker`, `pdf`, `patterns`, `update` (status: DRAFT, todos_open: 11 each)
- **Result:** Known defects 1–2 from DOMAIN.md closed. Recipe status is now machine-readable.
- **Open issues:** `scripts/cowork-agentic-repo.py` still contains mangled prose ("Recipes and recipes…") — cosmetic, not load-bearing. The 33 non-core recipes have no frontmatter yet.

## 2026-06-11 — Established MYCROFT.md as source of truth

- **Recipe:** manual
- **Inputs:** architecture review of the full repo; Codex cross-review; Gru SDD; principles discussion (Cowork session)
- **Outputs:** `MYCROFT.md` (new — constitution v0.1.0: 8 principles, verification stack, recipe lifecycle, TODO-closure evidence, attestation format), `DOMAIN.md` (new — domain manifest: actual layout, runnable command surface, known gaps/defects), `CLAUDE.md` (rewritten as pointer to MYCROFT.md), `AGENTS.md` (rewritten as pointer; also removed "recipes, recipes" rename shrapnel)
- **Result:** One governing file; precedence rule explicit; current-vs-planned architecture separated (domain layout is current; `data/raw`/`data/verified`/snickerdoodle CLI marked roadmap). Claude Code named as v0 runtime.
- **Open issues:** Known defects listed in DOMAIN.md §Known gaps: BLS `Recipes.txt` bug, `modes/RUN_LOG.md` path bug, scorer unimplemented, no recipe has a logged run, doctor script not built, person-named recipes need privacy review, skill/recipe terminology in manuscript unreconciled. README and `docs/` not yet updated to cite MYCROFT.md.

## 2026-05-28 — Recipe folder converted to verified-data workflows

- **Recipe:** manual
- **Inputs:** `recipes/`, `scripts/`, `README.md`, `DATA_CONTRACT.md`
- **Outputs:** `recipes/_shared.md`, `recipes/README.md`, active recipes, and draft/helper recipe files
- **Result:** Recipes now point students toward repo scripts, audits, and logs instead of prompt-only recipes.
- **Open issues:** Some workflows remain intentionally marked as draft until supporting scripts exist.

## 2026-05-28 — Removed copied Job-Ops source tree

- **Recipe:** manual
- **Inputs:** `data/career-ops-main/`, `scripts/ats/`, `recipes/`, `resumes/`
- **Outputs:** `.gitignore`, `README.md`, `DATA_CONTRACT.md`, provider docs
- **Result:** Removed the copied reference directory after useful pieces had been adapted into maintained repo paths.
- **Open issues:** Provenance now lives in docs and adapted files, not in a local source copy.

## 2026-05-28 — Normalized data directory names

- **Recipe:** manual
- **Inputs:** old mixed-case 80 Days and BLS data directories, `data/sec/form-d/`
- **Outputs:** `data/80-days-to-stay/`, `data/bls/`, lower-kebab SEC extracted folders, updated docs/scripts
- **Result:** Source/reference data directories now use lower-case kebab-case names. Maintained automation now uses lowercase `scripts/` by repo convention.
- **Open issues:** Some source data filenames and JSON field values still preserve upstream naming.

## 2026-06-13 -- Context parity + privacy pass + doctor (consolidated; re-logged after a git reset dropped prior entries)

- **Parity:** brought this repo to the Madison/Mycroft context architecture — ported `conformance.mjs`/`to-markdown.mjs`/`build-instructions.mjs`, added `instructions/` (6 shared rule modules + `reallocation-engine.md` + manifest) compiling to generated root `AGENTS.md`/`CLAUDE.md`, plus `.claude/` hooks (archive-guard + conformance-check) and `.github/workflows/verify.yml` (conformance + instruction drift guard). `MYCROFT.md` confirmed identical to the other Mycroft-domain repos.
- **Privacy pass (gap #6):** 14 person-named case-study recipes anonymized -> `case-*.md` role slugs; student names + Canvas submission-IDs scrubbed. Verified zero residual PII repo-wide. Git **history** also purged via `git filter-repo` (--invert-paths on the 14 old paths + --replace-text on names/IDs); force-pushed.
- **doctor (gap #5):** `scripts/doctor.mjs` (`npm run doctor`) — environment + npm-command-target + domain-dir checks + recipe-status dashboard. Surfaced gap #8: only 7/42 recipes carry lifecycle frontmatter; declared todos_open (77) vs 518 body `[TODO` markers.
- **Note:** a later `git reset`/`filter-repo` reverted edits to pre-existing tracked files (DOMAIN.md gaps reconciliation, this log, package.json scripts, generated AGENTS/CLAUDE) while new files survived; re-applied 2026-06-13. New files were unaffected.
- **Result:** doctor + conformance green; DOMAIN.md known-gaps reconciled (#1,#2,#5,#6 resolved; #3,#4,#7,#8 open).

## 2026-06-13 -- Backfill recipe lifecycle frontmatter (gap #8)

- **Commands:** One-off migration over recipes/ (excl. README + templates): prepended a `status/todos_open/last_gate/attestation/recipe_version` block to the 34 recipes that lacked one, injected the lifecycle keys into `_shared.md` (kept `type: contract`), and reconciled `todos_open` to the true `[TODO`-marker body count everywhere. 7 already-stamped recipes unchanged (idempotent).
- **Result:** doctor now reports 42/42 recipes with frontmatter, 0 missing; declared todos_open == body markers (518 = 518, mismatch gone). Conformance clean. DOMAIN gap #8 resolved.
- **Open issues:** All 42 remain `status: DRAFT` — promotion past DRAFT still requires a real gated run (gap #4) + attestation. Frontmatter is now the substrate for that lifecycle tracking.

## 2026-06-13 -- Build the Bayesian Role Scorer (gap #3)

- **Skill:** Implement the book's Chapter-11 decision core — the composite role scorer / combiner.
- **Inputs:** spec from `chapters/11-the-bayesian-role-scorer.md` (composite form, weights sponsorship 0.35 / fit 0.30, multiplicative liveness+timeline gates, threshold ~0.3, Apply/Consider/Skip, override discipline, auditability thesis) + `docs/search-profile-design.md` (weights are a function of the profile, not constants). Confirmed exact structure by reproducing the chapter's worked example backward.
- **Commands:** Wrote `scripts/score/role-scorer.mjs` — combiner only (reads per-role evidence records; does not compute components). Multiplicative gates × weighted votes; profile-conditional sponsorship weight (→0 when authorization doesn't need sponsorship); per-term audit trace with source labels (record / model-judgment / your-input); documented-override support (override without a reason is ignored, per Ch.11); JSON + Markdown report + skip-rate summary. Config block annotates every weight/threshold with provenance; role_quality weight + Consider floor left as documented `[VERIFY]` defaults (not pinned by the chapter). Built fixture `data/examples/ch11-roles.json` reproducing the chapter's two roles + gate/Consider/override cases. Wired `npm run score`.
- **Result:** Verified against the book — Cambridge biotech composite 0.446 → Apply; identical-fit non-sponsor 0.178 → Skip; ghost posting gated to 0 → Skip; Likely-tier → Consider; documented override flips Skip→Apply and records the reason. Conformance clean; doctor sees the new command. DOMAIN gap #3 resolved.
- **Open issues:** `[VERIFY]` weights (role_quality, Consider floor) need confirmation vs the system design document before real decisions. The scorer is a pure combiner — wiring the upstream feeds (Ch.7/8/9/10) to emit the per-role evidence envelope is separate (the run-envelope schema is still `[TODO: DEFINE]` in recipes/pipeline.md) and tied to the honest run (gap #4).

## 2026-06-14 -- The honest run (gap #4): first gated, logged recipe run

- **Recipe:** `oferta` (Ch.11 Bayesian role scorer), **sample mode**, run id `oferta-2026-06-14-001`.
- **Command:** `npm run score data/examples/ch11-roles.json` (stored script; no ad-hoc code).
- **Inputs:** verified fixture `data/examples/ch11-roles.json` + run-envelope (`mode: sample`).
- **Gates:** 1 Source ✓ · 2 Scope ✓ (sample) · 3 Data-shape ✓ · 4 Script-readiness ✓ · 5 Approval n/a (no live network/writes/model) · 6 Report ✓. Human adequacy gate: **PENDING attestation.**
- **Result:** 5 roles → Apply 2 · Consider 1 · Skip 2 (skip 40%). Cambridge 0.446 / non-sponsor 0.178 reproduce Ch.11. Output fully sourced (record / model-judgment / your-input).
- **Artifacts:** `logs/oferta-2026-06-14.json`, `reports/generated/oferta-2026-06-14.md`, `data/examples/role-scores.{json,md}`.
- **Flags:** skip-rate 40% < 50% (curated fixture, expected); `role_quality` weight 0 [VERIFY] drops the Ch.9 signal (gap #3); 1 documented override.
- **Open:** machine half of P4 done; **human adequacy (P4 second half) outstanding** — attest to promote `oferta` past DRAFT.

## 2026-06-14 -- Rename MYCROFT.md → SNICKERDOODLE.md (constitution rebrand)

- **Why:** disambiguate this repo's constitution from the shared **Mycroft** agent-OS frame it was forked from. Renamed to a cookie-recipe name fitting the book's "recipe" vocabulary.
- **Did:** `git mv MYCROFT.md SNICKERDOODLE.md`; rebranded the file's own identity (`# SNICKERDOODLE`, "Snickerdoodle is an agent-operating system…", lineage line preserved). Swapped every `MYCROFT.md` path/governance reference (instructions/ source, `conformance.mjs` required-files list, `manifest.yml` `@import`, CI comment, `DOMAIN.md`, `status.md`, `archive/README.md`, docs/). Rebranded this-repo "Mycroft" prose (P4, "a Snickerdoodle domain", audit doc); **kept** the cross-repo "Madison and Mycroft" shared-library mention.
- **Rebuilt:** `node scripts/build-instructions.mjs --promote` → `AGENTS.md` + `CLAUDE.md` regenerated; `CLAUDE.md` now imports `@SNICKERDOODLE.md`.
- **Untouched:** `data/` CSVs (real company names containing "mycroft") and prior RUN_LOG history (append-only).
- **Result:** conformance + doctor green; no stale `MYCROFT.md` outside data/history.

## 2026-06-25 — New domain on branch `freelance-gigs`: AI-doable gig finder (Upwork), first sample run

- **Why:** adapt the engine to find freelance gigs the user can finish with Claude (demo pages, interactive PPTs, websites, DB schemas…), Upwork first. Snickerdoodle constitution kept; only the domain swapped.
- **Branch:** `freelance-gigs` (off `main`).
- **Added:** `UPWORK-DOMAIN.md`; `data/upwork/` (`.gitignore` private-by-default + `README.md` + synthetic `gigs.sample.json`, 8 gigs); `scripts/upwork/ingest.mjs` (discovery + evidence derivation, labeled record/model-judgment/your-input; live Upwork API = marked `TODO[live]`); `scripts/score/gig-scorer.mjs` (adapted from Ch.11 `role-scorer.mjs` — votes ai_fit·0.45 + pay·0.30 + client_trust·0.25 × liveness × time_fit → Apply/Maybe/Skip + audit); `recipes/gig-scan.md` + `recipes/gig-score.md` (DRAFT); `package.json` gains `gig:ingest`, `gig:score`.
- **Command:** `npm run gig:ingest -- --sample` then `npm run gig:score -- data/upwork/gigs.sample.evidence.json` (stored scripts; sample mode; zero credentials; zero Claude tokens).
- **Result:** 8 gigs → Apply 2 · Maybe 2 · Skip 4 (**skip 50%**, healthy). Gates fire: "URGENT 12h" gated by time_fit (0.04), closed posting gated by liveness (0.02), flooded Next.js post demoted to Maybe. Output (private, gitignored): `data/upwork/gig-scores.{json,md}`.
- **Conformance:** `node scripts/conformance.mjs` on all new files → 8/8 conform. Privacy: `git add --dry-run data/upwork/` stages only `.gitignore`, `README.md`, `gigs.sample.json`; derived evidence + scores correctly ignored.
- **Open / not built:** live Upwork API pull (OAuth, ToS); real ai_fit via a Claude call (currently a labeled heuristic); time_fit effort model; weights/thresholds are v0 defaults; recipes DRAFT (no attestation); `DOMAIN.md` not yet rewritten (new domain doc added alongside instead). Not committed.

## 2026-06-25 — Setup Exercise: personal `search/` layer (INFO 7375), freelance-framed

> Drafted with Claude Code; the corrections below are conservative/defensible — confirm the trimmed
> skills and set the profile.yml numbers before final submit. No `search/private-notes.md` content here.

- **Why:** INFO 7375 setup exercise — build the personal-data layer that makes the engine *mine*. Framed around the AI-doable freelance-gig mode (professor-approved domain).
- **Built (agent extract/draft/format):** `search/resume.json` (structured record from my real résumé data, sanitized — no phone/address), `search/profile.yml` (freelance-framed: target categories web/database/data-ml, visa `no constraint`, sponsorship `non-issue`, real gates = liveness + time_fit), `search/gaps.md` (5 evidence-backed gaps), `search/private-notes.md` (gitignored). Guard reconciled so `search/resume.json` is committable (`.gitignore` re-include + `doctor.mjs` `search/` exemption); `private/` + root protections unchanged.
- **Attestation pass — 3 corrections to `resume.json`:**
  1. Summary read "Lead Engineer with 6+ years" → corrected to "~5 years full-time (2019–2024), SWE→Senior→Lead, + 2025 co-op" — the draft rounded up across the 2024→2025 study gap and generalized the title.
  2. Removed skills I can't readily defend in an interview — **RLHF fine-tuning, Computer Vision, Multimodal AI** — present in my skills file but not demonstrated in any role/project.
  3. Softened "GuitarZero used by real users" → "publicly deployed at guitarzero.vercel.app" — the usage claim wasn't verifiable.
- **Top gap (from `gaps.md`):** Row 1 — **no visible freelance footprint** (no reviews / Job Success Score). It's the binding constraint on winning gigs (the scorer weights `client_trust`; real senior-independent postings expect a track record), not my engineering ability.
- **Killed row + why:** Deleted the "free-board data-ml demand is labeling, not senior LLM builds" row — it's *channel selection* (where I look for gigs), not a gap in my own evidence.
- **`profile.yml` field corrected:** corrected the draft's `budget_floor_usd` placeholder 250 → **200**, and confirmed `weekly_availability_hours` at **10** (my real freelance bandwidth as a full-time student).
- **Verification check (Step 4):**
  - *resume.json:* Entries trace to my structured résumé; I removed three over-stated/undefendable items. Remaining %/$ metrics (70%, ~$2M, 35%) are my own prior-résumé claims I can source in an interview — not agent inventions.
  - *profile.yml:* Visa stated "no constraint" for the freelance mode (visa doesn't gate freelance triage), with an explicit note that F-1 self-employment has real rules to confirm with my DSO; STEM eligibility marked "uncertain" (not DSO-confirmed); sponsorship "non-issue."
  - *gaps.md:* Every gap cites something real — live Remotive URLs from my own scan, the scorer's code (`client_trust` weight, `time_fit` gate), or a pattern across the build-gig fixtures. I killed the one row whose "evidence" was a market observation, not a demand on my record.
- **Conformance:** `node scripts/conformance.mjs search/resume.json search/profile.yml` → 2/2 conform. `npm run doctor` privacy ✓ (resume.json committable via `search/` carve-out; `private-notes.md` ignored).
- **Submission:** push fork to GitHub + Canvas link (pending). AI Use Disclosure: `AI-USE-DISCLOSURE.md`.

## 2026-06-25 — freelance-gig-triage (Remotive, live-data run) — Mode Build assignment

- **Inputs:** 10 real contract/freelance postings pulled live from Remotive (public URLs, not personal data).
- **Command:** `npm run gig:ingest -- --remotive --limit 20 --job-types contract,freelance` then `npm run gig:score -- data/upwork/gigs.remotive.evidence.json`.
- **Result:** 10 gigs → Apply 7 · Maybe 0 · Skip 3 (**skip 30%**, below the ~50% healthy mark — flagged in the report).
- **Gates fired:** `time_fit` gated 3 "Online Data Analyst" gigs at 0.04 — **false gates** (parser matched "today/immediately" in boilerplate); `liveness` + `client_trust` were flat defaults (Remotive supplies neither).
- **Verified vs inferred:** `pay` = record; `client_trust` + `liveness` = neutral defaults (not verified); `ai_fit` = heuristic model-judgment (heaviest weight 0.45); `time_fit` = parsed (mis-fired).
- **Defects found:** (1) loose deadline parser → false 0-day gates; (2) `ai_fit` over-rates and no counter-signal on this source → over-applies (Head of Sales / QA Rater / Writer scored Apply).
- **Stage:** RUNNABLE-SAMPLE. Open `[TODO]`: live Upwork pull, real `ai_fit` Claude call, effort model, weight tuning. Mode file `recipes/freelance-gig-triage.md`; write-ups under `assignments/submissions/gaurav-bakale/`. Private outputs gitignored; not committed.

## 2026-08-16 — GateProof Task 4 deterministic black-box invariant evaluator

- **Inputs:** approved GateProof v2 design, Task 4 brief, `recipes/contracts/role-scorer-gates.v1.json`, Chapters 11/16, and the scorer's public adapter boundary. Synthetic fixtures only; no private ATS or applicant data.
- **Artifacts:** `scripts/gateproof/fixtures/named-cases.json`, `scripts/gateproof/cases.mjs`, `scripts/gateproof/invariants.mjs`, and `scripts/gateproof/invariants.test.mjs`.
- **TDD:** initial focused run failed with expected `ERR_MODULE_NOT_FOUND`; later red-first checks exposed missing two-gate invalid coverage and a self-consistent trace that omitted a required gate before the minimum fixes.
- **Domain:** 6 fictional named roles; 438 sorted base roles; 48 sorted relation pairs; case-definition SHA-256 `66da66e56b419e1a08e37ceacd659464f2567a6acc3083ef7932111d6b1151d5`.
- **Commands:** `node --test scripts/gateproof/invariants.test.mjs scripts/score/role-scorer.test.mjs`; `node scripts/conformance.mjs scripts/gateproof scripts/score`.
- **Result:** 38/38 focused tests passed; 11/11 files conformed. Production adapter showed no declared G1–G10 violation over this finite domain; injected faulty adapters were detected by their targeted relations.
- **Environment blocker:** broader `npm run verify` and standalone manifest check stopped because the active Python environment lacks the `yaml` module needed to parse `metadata.yaml` / `.ai/manifest.yaml`; no dependency installation was attempted. The requested targeted conformance was unaffected.
- **Open:** human adequacy remains a hard gate. Task 5 mutation catalog/challenge and later evidence assembly are outside this run.

## 2026-08-16 — GateProof Task 4 review round 1 corrective run

- **Correction to prior entry:** the earlier 38/38 clean focused run was an interim conformance result, not sufficient evidence that the independent oracle was adequate. Review found six gaps: G7 did not require override preservation/final-decision distinguishability; G9 self-reconciled traces without binding them to accepted input and contract weights; empty paired relations passed vacuously; faulty adapters depended on production scoring; recommendation boundaries were implicit; and repeated transformed role IDs made observation identifiers non-unique.
- **TDD red:** added focused cases for all six findings. Pre-repair result: 17 passed, 7 failed out of 24 invariant tests; each failure matched a review finding.
- **Repairs:** G7 now checks documented override preservation plus final recommendation; G9 checks required vote/gate factor sets and reconciles values, declared weights, multipliers, and sources to input/contract; G1–G8 require uniquely identified witnesses; faulty tests use an independent contract-fixture adapter; explicit 0.20/0.30 boundary roles enter the case definition/fingerprint; relation pairs and observations carry unique stable IDs.
- **Domain:** 440 sorted base roles; 48 uniquely identified relation pairs; revised case-definition SHA-256 `dbf9b7daca24825c405ae92b979b752b0f460586c5edccdbeced2c90dc1b526c`.
- **Commands:** `node --test scripts/gateproof/invariants.test.mjs scripts/score/role-scorer.test.mjs`; `node scripts/conformance.mjs scripts/gateproof scripts/score`; `git diff --check`.
- **Result:** 44/44 focused tests passed; 11/11 files conformed; diff check clean. G4 remains numeric-composite-only, and Task 3 scorer behavior remains covered by its unchanged integration tests.
- **Open:** machine evidence remains bounded to the declared synthetic domain; human adequacy and Task 5 mutation challenge remain separate gates.

## 2026-08-16 — GateProof Task 4 review round 2 corrective run

- **Correction to round 1:** boundary-role allocation still depended on JSON weight-key insertion order; G7 could accept identical closed-gate trace deletion and could throw on a deleted override field; adapter outputs were not checked for duplicate, extra, or missing roles.
- **TDD red:** the first aggregate run passed 24 and failed 5 of 29 invariant tests. The reordered-contract test initially used an order that did not change allocation, so it was corrected to put `fit` first and then observed failing independently before implementation.
- **Repairs:** canonical sorted factor allocation is recorded in and fingerprinted by the case definition; G7 requires explicit zero multiplier plus input source in both closed-gate outputs and handles absent override fields as violations; a central adapter boundary validates every return for exact cardinality and unique identity-set equality, recording stable `INVALID_ADAPTER_OUTPUT` observations.
- **Domain:** 440 base roles and 48 relation pairs unchanged; revised base SHA-256 `4391120603518e2f90c3cb3132333735717082c560359ad07638c634e62f7d6a`; revised case-definition SHA-256 `be82f08152ced4b941c6ed1ee913b9aa5a99348fb88b03a1772c6cd5be75c8cf`.
- **Commands:** `node --test scripts/gateproof/invariants.test.mjs scripts/score/role-scorer.test.mjs`; `node scripts/conformance.mjs scripts/gateproof scripts/score`; `git diff --check`.
- **Result:** 49/49 focused tests passed; 11/11 files conformed; diff check clean. Prior G1–G10 repairs, independent fake adapters, G4 composite-only behavior, and Task 3 scorer tests remain intact.
- **Open:** machine evidence remains bounded to the declared synthetic domain; human adequacy and Task 5 mutation challenge remain separate gates.

## 2026-08-16 — GateProof Task 5 mutation challenge

- **Scope:** synthetic GateProof v1 fixtures only; no network, credentials, private ATS data, or real applicant data.
- **TDD red:** the initial challenge test failed with the expected `ERR_MODULE_NOT_FOUND` for `scripts/gateproof/mutations.mjs`. After the seven declarations and canonical selector passed, the pass-through survivor test failed because the runner did not yet accept an injected mutation set; the minimum injection seam made that test green.
- **Artifacts:** added seven isolated faulty adapters and the mutation runner in `scripts/gateproof/mutations.mjs`; added mutation, ordering, and survivor tests; enriched invariant violations with finite-domain counterexample metadata without changing adapter output validation.
- **Commands:** focused mutation/invariant test; final four-file repository JS test suite; `node scripts/conformance.mjs scripts/gateproof scripts/score`; import-boundary `rg` checks; `git diff --check`.
- **Result:** 32/32 focused tests and 60/60 final repository JS tests passed. All seven declared mutations were observed killed by their targeted rule; an injected production pass-through was observed survived. All 13 GateProof/scorer JS/JSON files conformed, the diff check was clean, no production scorer imported the mutation module, and the mutation module imported no production scorer function.
- **Open:** counterexamples are canonical only within the declared `gateproof-v1` finite domain; this is not a claim of global minimality or human adequacy. Contract snapshot fields marked unsettled remain unsettled.

## 2026-08-16 — GateProof Task 5 review round 1 corrective run

- **Correction to prior entry:** the original mutation numerator was not adequately protected. A missing targeted witness or malformed adapter output could create a targeted-rule violation and be misreported as a semantic kill; exported mutation adapters also depended on a runner-injected contract argument, and counterexample classes were inferred by the evaluator rather than declared by the case generator.
- **TDD red:** added focused regressions for empty adapter output, missing G1 coverage with a production pass-through, a targeted-witness-only unstable crash, malformed mutation declarations, direct invocation of all seven exported adapters, explicit pair classes, and closed-gate G7 canonical ordering. The false-kill tests initially returned ordinary results, direct invocation threw on an undefined contract, and G7 selected `documented-override` instead of the boundary witness.
- **Repairs:** challenge preflight now rejects incomplete rule coverage, invalid metadata, malformed declarations, invalid adapter output, and centrally observed unstable errors with stable `MUTATION_HARNESS_ERROR` reasons. Only error-free violations tied to declared witness IDs enter killed/survived classification. Each mutation adapter closes over a deep-frozen v1 contract and directly implements `Adapter({ roles, profile })`. Case generation owns explicit pair/base fixture and value classes, fingerprints that classification, and declares `G7:closed-gate-override` as `named/boundary`; invariant annotation consumes those declarations without name/value inference.
- **Commands:** full four-file repository JavaScript suite; `node scripts/conformance.mjs scripts/gateproof scripts/score`; import-boundary `rg` checks; `git diff --check`.
- **Result:** 66/66 tests passed and 13/13 GateProof/scorer JS/JSON files conformed. The legitimate seven mutations remain killed by their targeted semantic witnesses, the pass-through remains survived, and invalid challenge evidence is excluded from the mutation numerator by a harness stop.
- **Open:** evidence remains bounded to synthetic `gateproof-v1`; human adequacy and the contract's unsettled snapshot fields remain outside this machine result.

## 2026-08-16 — GateProof Task 5 review round 2 corrective run

- **Correction to round 1:** the central adapter boundary still validated only role identity/cardinality. Identity-preserving outputs with null decisions and an empty trace, or with only `role_id`, reached relation logic and could be misclassified as semantic kills; evaluator canonicalization failures could also escape as raw `TypeError` exceptions.
- **TDD red:** added the two exact malformed-role reproductions plus a structurally valid output carrying an undefined extra field. All three initially escaped the required harness contract through `canonicalJson(undefined)`.
- **Repairs:** every successful adapter output role is now contract-shape validated before relation comparison: finite composite; valid machine/final recommendations; coherent override/final decision; exact required vote/gate factor sets; finite trace values; and nonblank trace source/arithmetic fields. The provenance mutation now carries an explicit `<dropped>` non-label sentinel so it remains structurally valid and is still killed semantically by G6. Any remaining evaluator-internal exception becomes deterministic `MUTATION_HARNESS_ERROR` / `EVALUATOR_INTERNAL_ERROR` with error code and name. Expected scorer `INVALID_INPUT` observations remain evaluator data for G8.
- **Commands:** full four-file repository JavaScript suite; `node scripts/conformance.mjs scripts/gateproof scripts/score`; import-boundary `rg` checks; `git diff --check`.
- **Result:** 69/69 tests passed and 13/13 GateProof/scorer JS/JSON files conformed. Both reviewer payloads stop outside the mutation numerator; seven declared mutations remain killed, the production pass-through remains survived, and Task 4 production integration remains green.
- **Open:** evidence remains bounded to synthetic `gateproof-v1`; human adequacy and unsettled policy values remain separate decisions.

## 2026-08-16 — GateProof Task 6 reproducible evidence envelope and assurance case

- **Scope:** synthetic fixed test contexts and temporary output directories only; no network, credentials, private ATS data, or real applicant data.
- **TDD red:** the first audit test run failed with the expected `ERR_MODULE_NOT_FOUND` for `scripts/gateproof/audit.mjs`. A later report-completeness test failed because the Markdown omitted the stored implementation snapshot, case-domain membership, validation responses, and trace-reconciliation findings; those sections were then added from the same envelope arrays.
- **Artifacts:** added `scripts/gateproof/audit.mjs` and `scripts/gateproof/audit.test.mjs`. The builder sorts and fingerprints declared source manifests, derives run IDs from UTC time plus contract/production hashes, preserves dirty or unavailable Git state, derives every reported numerator/denominator from stored named arrays, and emits only the approved bounded conclusion. The paired writer reserves both absent targets before rename, reopens both outputs for agreement checks, and removes only paths it created on a harness failure.
- **Commands:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs scripts/gateproof/invariants.test.mjs scripts/gateproof/mutations.test.mjs`; `node scripts/conformance.mjs scripts/gateproof logs/RUN_LOG.md`; `git diff --check`; `git diff --cached --check`.
- **Result:** 58/58 GateProof tests passed; 12/12 GateProof JS/JSON plus run-log files conformed; worktree and staged diff checks were clean. Collision, partial-write, and fingerprint-mismatch tests preserved the prior JSON/Markdown pair byte-for-byte and left no temporary files.
- **Open:** this task implements evidence construction/rendering/pair publication, not the later CLI that supplies a live run context. The recorded conclusion is finite-domain conformance language; a named human attestation remains absent, and the contract's unsettled snapshot fields remain unsettled.

## 2026-08-16 — GateProof Task 6 review round 1 corrective run

- **Correction to prior entry:** the original fixed “success” context covered only three of ten relations and two of seven declared mutations but still received the clean conclusion. Source paths, case-definition fingerprints, Git state, count summaries, mandatory unknowns, and failed outcomes were incompletely validated. The original placeholder-then-rename writer also made empty final paths visible before verified content and was not a cross-directory atomic pair operation.
- **TDD red:** 15 of 22 focused tests initially failed on the review payload. After the main repair, added boundary regressions for empty mutation evidence, Windows-absolute manifest paths, counterexample/attestation tampering, and renderer-level outcome tampering; those produced the expected additional red failures before their minimum fixes.
- **Repairs:** clean status and the exact bounded conclusion are now derived only from exit 0, the clean stop condition, zero production violations and adapter errors, exact G1–G10 observation membership, and all seven catalog mutations killed. Failed runs retain named reasons, violations, errors, survivors, and missing coverage without affirmative claim text. Every stored count/outcome is re-derived during rendering/publication. The case-definition hash is recomputed without its `fingerprint` field and enters the run ID. Manifest/Git paths must be canonical contained repository-relative paths; Git clean/dirty/unavailable states are coherent. Three mandatory untested areas are always present, including human judgment. Publication writes, closes, and verifies both temporary files before atomically linking each complete file to its absent final path; injected close and post-link failures clean only invocation-owned paths and allow the same run to retry.
- **Commands:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs scripts/gateproof/invariants.test.mjs scripts/gateproof/mutations.test.mjs`; `node scripts/conformance.mjs scripts/gateproof logs/RUN_LOG.md`; `git diff --check`.
- **Result:** 72/72 GateProof tests passed; 12/12 GateProof JS/JSON plus run-log files conformed; diff check clean. A stored failed pair was reopened with matching failure state, and collision/injected-finalization tests left no stranded JSON, Markdown, or temporary file before successful retry.
- **Open:** two final paths in different directories cannot appear as one filesystem-atomic pair. Caught failures are fail-clean, but abrupt process or operating-system death between the two complete-file links can leave one complete final plus temporary recovery material. The later CLI still owns live-context assembly; human judgment and unsettled snapshot fields remain outside this machine result.

## 2026-08-16 — GateProof Task 6 review round 2 corrective run

- **Correction to round 1:** mutation result state and counterexamples were still trusted after only a targeted-rule check; validation responses were counted without reconciling them to every declared G8 and blank-reason G7 invalid case; canonical source ordering used process-locale collation.
- **TDD red:** the first expanded audit/contract run passed 29 and failed 8 of 37 tests. Fabricated coverage/non-witness/error-backed kills were accepted, a noncanonical counterexample was accepted, empty/duplicate/tampered validation observations did not become explicit failed evidence, and en-US versus sv-SE collation changed manifest hashes and run IDs.
- **Repairs:** audit mutation outcomes are independently re-derived only from declared, error-free, valid-shaped semantic witnesses and the approved canonical selector. Validation reconciliation derives the 13 expected invalid cases from the declared pair domain, requires exactly one stable `INVALID_INPUT` response plus a held corresponding relation and no adapter error, and records named failure reasons otherwise. All GateProof canonical ordering now uses locale-independent UTF-8 byte comparison, including source manifests and case-definition inputs that feed run identity.
- **Real pipeline check:** the generated 440-role/48-pair domain built and rendered cleanly with 10/10 relation coverage, 13/13 reconciled invalid cases, and 7/7 valid mutation kills. Tampering the actual `G8:liveness:above-one` response to remove `INVALID_INPUT` produced `INVALID_EVIDENCE_RECONCILIATION`, rendered `INVALID_INPUT_NOT_OBSERVED`, and suppressed the affirmative invalid-evidence claim.
- **Scope and limits:** synthetic public fixtures only; no network, credentials, private ATS data, or applicant data. The exact bounded conclusion remains finite-domain evidence, not an adequacy verdict. Cross-directory pair publication and abrupt process-death limits are unchanged from round 1.

## 2026-08-16 — GateProof Task 6 review round 3 corrective run

- **Correction to round 2:** the audit re-derived a mutation kill from eligible targeted witnesses but did not classify invalid sibling records. A valid G1 witness could therefore coexist with fabricated harness/error, coverage, non-witness, or malformed mutation evidence while the run remained clean.
- **TDD red:** `node --test scripts/gateproof/audit.test.mjs` passed 28 and failed 2 of 30 tests. The exact mixed `gate-as-vote` payload retained its legitimate G1 kill but omitted an adjacent fabricated `MUTATION_HARNESS_ERROR`; valid non-targeted semantic evidence also lacked an explicit all-record review partition.
- **Repairs:** every stored mutation violation is now named in `mutation_violation_review` and classified as either a valid semantic violation or a `mutation_evidence_error`. Valid targeted semantic records alone determine kill state and canonical counterexample; valid non-targeted semantic records are retained without error. Error-coded, coverage, non-witness, and malformed records are named with stable reasons, force `MUTATION_EVIDENCE_ERRORS`, render in Markdown, and suppress the clean conclusion even when a legitimate kill remains.
- **Focused verification:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs` — 39/39 passed.
- **Locale verification:** `env LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs` — 39/39 passed; the same command under `LANG=sv_SE.UTF-8 LC_ALL=sv_SE.UTF-8` — 39/39 passed.
- **Full verification:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs scripts/gateproof/invariants.test.mjs scripts/gateproof/mutations.test.mjs` — 80/80 passed.
- **Real pipeline build/render:** 10/10 relations, 13/13 invalid cases, 7/7 mutation kills, and all 1,413 stored mutation violations classified as semantic with zero evidence errors; Markdown rendered and the exact bounded conclusion was emitted for that clean finite-domain run.
- **Conformance and diff:** `node scripts/conformance.mjs scripts/gateproof logs/RUN_LOG.md` — 12/12 conformed; `git diff --check` — clean with only the two intended audit source/test files modified before this append.
- **Limits unchanged:** synthetic finite-domain evidence, named-human review, unsettled snapshot fields, later CLI context assembly, cross-directory pair non-atomicity, and abrupt process/OS-death behavior remain outside this repair.

## 2026-08-16 — GateProof Task 6 review round 4 corrective run

- **Correction to round 3:** allowed-but-false `changed_field_count`, `fixture_class`, `value_class`, and `role_id` values still entered the canonical counterexample selector without reconciliation to the recorded case. A caller could forge the actual `G1:timeline-zero` witness from `{1,named,boundary,named-ch11-proven-sponsor}` to `{0,generated,interior,fabricated-ranking-role}`, supply that forged counterexample, and retain a clean conclusion.
- **TDD red:** the first expanded audit run passed 30 and failed 5 of 35 tests. The exact forged real-pipeline counterexample was accepted; each ranking field remained independently trusted; an extra changed leaf was ignored; and case/relation tampering reached later mutation logic instead of failing at the recorded case boundary.
- **Repairs:** the audit now derives and fingerprints a 489-member mutation-witness domain from the 48 recorded relation pairs, 440 base cases, and deterministic replay witness. It independently recomputes changed-leaf paths/counts, fixture/value classes, canonical role identity, rule/case membership, and the generator's case-classification fingerprint. Every mutation violation is reconciled to that domain before selection; field mismatches become named mutation evidence errors and suppress the conclusion, while a forged supplied canonical counterexample is rejected. Rendering/publication revalidates the witness-domain count, records, fingerprint, and resulting mutation classifications.
- **Focused and locale verification:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs` — 44/44 passed; the same command under both `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` and `LANG=sv_SE.UTF-8 LC_ALL=sv_SE.UTF-8` — 44/44 passed in each locale.
- **Full verification:** `node --test scripts/gateproof/audit.test.mjs scripts/gateproof/contract.test.mjs scripts/gateproof/invariants.test.mjs scripts/gateproof/mutations.test.mjs` — 85/85 passed. `node scripts/conformance.mjs scripts/gateproof logs/RUN_LOG.md` — 12/12 conformed. `git diff --check` — clean.
- **Real pipeline build/render:** the generated 440-role/48-pair domain remained clean at 10/10 relation coverage, 13/13 invalid cases, 7/7 mutation kills, and all 1,413 mutation violations semantic with zero evidence errors. The exact bounded conclusion rendered for the untampered run; the forged `G1:timeline-zero` ranking/counterexample was rejected and could not emit it.
- **Limits unchanged:** evidence remains bounded to the synthetic finite domain; named-human adequacy review, unsettled snapshot fields, later CLI context assembly, cross-directory pair non-atomicity, and abrupt process/OS-death behavior remain outside this repair.

## 2026-08-16 — GateProof Task 6 review round 5 corrective run

- **Correction to round 4:** free-form warning and extra-untested-area strings accepted CR/LF/control characters and rendered without Markdown escaping. A clean envelope could therefore carry a second `## Bounded conclusion` heading and prohibited assurance/legal-safety wording. Other context strings stored in JSON or interpolated into Markdown had the same unbounded-text boundary, and publication did not independently assert the final section sequence.
- **TDD red:** the exact multiline warning and untested-area payloads, adjacent forbidden/control-string fields, renderer tampering, and Markdown escaping produced 6 expected failures in the first 42-test audit run. The independent maximum-length regression then failed 0/1 before the limit was restored. A later 35-failure construction regression was traced to a misapplied `return` in `sourceSet`, corrected once, and the focused/full suites were rerun cleanly.
- **Repairs:** all externally supplied strings that can enter the envelope are recursively checked without normalization. Evidence text is limited to 4,096 Unicode code points, must be single-line and free of C0/C1 and Unicode line/paragraph separators, and rejects named universal/global-safety, legal-validity, complete-assurance, and equivalent overclaim phrases with stable `INVALID_EVIDENCE_TEXT` reasons. Rendering escapes Markdown structure in text/cells and uses safe dynamic code spans. Envelope rendering revalidates text as `HARNESS_ERROR`, then requires the exact clean/failed heading sequence, exactly one terminal clean conclusion only for a clean outcome, no forbidden overclaim, and run-ID/fingerprint agreement before pair publication.
- **Verification:** focused audit+contract 52/52; en-US 52/52; sv-SE 52/52; full GateProof 93/93; stored real-pipeline-filtered checks 6/6. The generated 440-role/48-pair run remained clean at 10/10 relation coverage, 13/13 invalid cases, 7/7 mutation kills, and 1,413/1,413 semantic mutation violations with zero evidence errors and exactly one bounded-conclusion heading. Conformance and worktree/staged diff checks were clean.
- **Scope and limits:** synthetic public fixtures and temporary directories only; no network, credentials, private ATS data, or applicant data. Named-human adequacy review, unsettled snapshot fields, later CLI context assembly, cross-directory pair non-atomicity, and abrupt process/OS-death recovery remain outside this repair.

## 2026-08-16 — GateProof Task 6 breaker ruling resolved before Task 7

- **Correction to round 5:** the prior entry's statement that evidence text rejected “equivalent overclaim phrases” was broader than the tested vocabulary. The approved upstream-truth phrase, a plain scorer-safety assertion, and Unicode format controls were not covered at `fd6a082`; those were real publication-boundary gaps, not waived evidence.
- **TDD red:** exact construction, renderer-tampering, and paired-writer regressions all failed first on the approved upstream-truth payload. Adjacent cases covered the plain safety payload and Unicode `Cf` controls U+200B and U+202E.
- **Repair:** evidence validation now rejects those two claim forms after NFKC-safe Unicode handling and rejects all Unicode format controls with stable `INVALID_EVIDENCE_TEXT` metadata. Renderer and writer integrity checks reuse that validation; rejected writes leave both temporary output directories empty.
- **Focused verification:** the three breaker regressions passed 3/3; the audit/contract suite passed 55/55. Scope remains synthetic fixed contexts and temporary directories; no network, credentials, private ATS data, or real applicant data were used.

## 2026-08-16 — GateProof Task 7 CLI and CI integration

- **Scope:** local contract, fictional GateProof fixtures, temporary repository copies, and temporary evidence directories only; no network, credentials, private ATS data, or real applicant data.
- **TDD red:** the initial CLI test failed with the expected missing-module error. The first implementation run passed 5/8 tests; process entry detection, a malformed test adapter, and unknown-argument dispatch were corrected. Follow-up red/green checks established that the production source fingerprint includes the CLI-resident adapter and that check output discloses provisional recipe/card links.
- **Artifacts:** added the injectable `runGateProof` API and the exact `--check`/`--audit` entry point, stable exits 0/2/3/4/5/6, bounded summaries, API-only adapter/mutation injection, no-write check mode, paired audit publication, package scripts, and the CI step after manifest verification. The Task 6 breaker correction and regressions are included in the same scoped change.
- **Verification:** `npm run test:gateproof` passed 124/124. The production check recorded G1–G10 observation counts with zero recorded violations and fingerprint prefix `4670e79a121f`. A pre/post `git status --porcelain=v1 --untracked-files=all` comparison was byte-identical (`cmp` 0; both snapshots SHA-256 `6df6c43d966cd46f2bee47b4fd07664858f64113113ce68a98af2c59249680da`). Conda-backed `npm run verify` passed conformance and manifest checks with the four existing manifest warnings; Conda-backed `npm run doctor` passed privacy and runnable-command checks with optional Pandoc absent.
- **Open:** the Task 8 recipe/card files do not exist yet, so their linked versions are explicitly reported as provisional. Human adequacy, the finite synthetic domain, and unsettled policy fields remain outside the machine result.

## 2026-08-16 — GateProof Task 7 review round 1 corrective run

- **Correction to prior entry:** Task 7 could accept unsupported or incomplete contract rule registries, derive audit exit 0 before the evidence assembler found incomplete mutation coverage, fingerprint a supplied repository root while the API executed module-root scorer code, and crash during ESM initialization when the ambient contract was malformed. Those paths invalidated the earlier clean-CLI claim and are corrected here.
- **TDD red:** strict-registry validation first failed on a missing G10 contract. Six CLI reproductions then passed 1 and failed 5: copied-root rule mismatch exited 1 with an eager-import stack, partial mutation API/process runs exited 0, copied-root faulty scorer API exited 0 while its process CLI exited 3, and malformed-contract direct import crashed. The mutation-factory export separately failed at module linking before implementation.
- **Repairs:** contracts now require exact unique G1–G10 identifiers and the approved relation name per identifier. Audit exit and stdout are derived from the assembled evidence outcome, with incomplete declared mutation coverage mapped to exit 4 and a rebuilt agreeing JSON/Markdown pair. `runGateProof({root})` asynchronously loads cache-keyed scorer, case generator, evaluator, audit, and supplied-contract mutation factory modules from that root; a copied CLI must match the executing API module. Mutation contract loading is lazy, so direct import does not read ambient policy data.
- **Verification:** review-specific regressions passed 6/6; CLI/contract/mutation focused suites passed 37/37; `npm run test:gateproof` passed 132/132. The default production check recorded zero violated observations for G1–G10 with fingerprint prefix `2056c6662c41`.
- **Open:** evidence remains bounded to the finite synthetic domain. Task 8 recipe/card versions remain explicitly provisional, and human adequacy plus unsettled policy fields remain separate gates.

## 2026-08-16 — GateProof Task 7 review round 2 corrective run

- **Correction to round 1:** contract v1 still admitted semantic changes to hardcoded gate paths/ranges, rule evidence labels, source labels, and recommendation ordering. Source fingerprints were captured only after dynamic module loading and `now()`, allowing a run to execute one scorer while reporting another. API parameter defaults also called `path.join` before validating null/non-object options and invalid roots.
- **TDD red:** the two new contract tests failed on the liveness-path/range, G5 evidence-label, allowed-source, and recommendation-order changes. Four focused CLI reproductions failed: a copied semantic-contract change exited 0, null options rejected with a destructuring `TypeError`, and both an exact `now()` scorer replacement and a post-load adapter mutation produced clean exit 0 evidence.
- **Repairs:** contract v1 now binds the exact liveness/timeline names, paths, `[0,1]` ranges, G1–G10 relation/evidence-level mapping, ordered source registry, and recommendation ordinal mapping. GateProof captures canonical production/verifier manifests before dynamic loading, keys every direct root module URL by the captured file hash, and rechecks the complete snapshot after module loading, after run callbacks/evaluation, and immediately before audit publication. Any source change stops with exit 6 before evidence files. Options and root values are validated before output-path defaults are derived, so invalid API shapes resolve to the stable exit-2 result.
- **Verification so far:** the focused CLI/contract/mutation suites passed 42/42, including the stationary copied faulty scorer at matching API/process exit 3; `npm run test:gateproof` passed 137/137.
- **Open:** evidence remains bounded to the finite synthetic domain. Task 8 recipe/card versions remain explicitly provisional, and human adequacy plus unsettled policy fields remain separate gates.
- **Final verification:** `npm run gateproof` exited 0 with G1–G10 at zero observed violations and production fingerprint prefix `c9cc38ba8ef0`; its pre/post Git-status snapshots were both 155 bytes with SHA-256 `9e61db6bbf117d36e15fd390037f878f65600b13bc36f413a1071a35591e3c39` and `cmp` exit 0. Focused conformance passed 18/18. Conda-backed `npm run verify` passed 152-file conformance, the manifest check with four existing warnings, and GateProof; Conda-backed `npm run doctor` passed privacy and command checks with optional Pandoc absent. The existing Conda `requests` dependency warning did not alter either exit status.

## 2026-08-16 — GateProof Task 7 review round 3 corrective run

- **Correction to round 2:** file-hash query keys covered direct dynamic imports but did not propagate into those modules' relative ESM imports. Reusing one parent process could therefore retain an unchanged `cases.mjs` or `audit.mjs` bound to the first-run queryless `contract.mjs`, then report a later contract-module fingerprint while executing the cached transitive implementation.
- **TDD red:** in one parent process, a copied-root clean check exited 0; after changing only `contract.mjs` canonicalization to fail on role objects, the second API check incorrectly exited 0 while a fresh process exited 2, and the API audit wrote a clean pair. Restoring valid but byte-different transitive ordering code then produced evaluation order different from a fresh API process. Separate assertions showed injected runs had no stable test-context marker in RunResult, stdout, JSON, or Markdown.
- **Repairs:** every default production/root-dependent API or CLI run now resolves `now()` in the parent between complete source snapshots and sends a versioned JSON request to a dedicated root worker. The worker calls a non-spawning internal runner, independently compares the parent manifest before any root dynamic load, rechecks after callbacks/evaluation and before result or audit publication, and returns a bounded structured result. Each run therefore starts with an empty ESM cache for the complete root graph. API-only adapter/mutation injection remains in-process but is labeled `injected-test-harness` in RunResult/stdout and, for audit, JSON options plus a rendered warning; default runs are labeled `default-production-worker`.
- **Verification so far:** the four focused worker/context regressions passed 4/4, the full CLI suite passed 18/18, and `npm run test:gateproof` passed 138/138.
- **Open:** evidence remains bounded to the finite synthetic domain. Task 8 recipe/card versions remain explicitly provisional, and human adequacy plus unsettled policy fields remain separate gates.
- **Final verification:** `npm run gateproof` exited 0 through `default-production-worker`, with G1–G10 at zero observed violations and production fingerprint prefix `4ac063a39640`; pre/post Git-status snapshots were both 114 bytes with SHA-256 `81ce64378982b4afb3e3102902fdeb5967d1d31eb5ddac7f62a76c66b0b30fca` and `cmp` exit 0. Focused conformance passed 19/19. Conda-backed `npm run verify` passed 153-file conformance, the manifest check with four existing warnings, and the fresh-worker GateProof check; Conda-backed `npm run doctor` passed privacy and command checks with optional Pandoc absent. The existing Conda `requests` dependency warning did not alter either exit status.

## 2026-08-16 — GateProof Task 7 review round 4 corrective run

- **Correction to round 3:** the fresh worker's versioned response was still treated as trusted after only checking that `exitCode`, `stopCondition`, and `stdout` had plausible primitive types. The exact protocol-v1 forgery `{exitCode:0, stopCondition:"HARNESS_ERROR", stdout:"The scorer is safe.\n"}` therefore crossed the parent boundary as exit 0 in both modes.
- **TDD red:** the exact forged-result check/audit regression and strict schema/path/source/stdout/write matrices failed 0/3 first. Later independent probes showed that mutually forged raw mutation/stdout and evaluation fields could contradict an otherwise agreeing stored pair and still exit 0; each probe was observed red before its consistency check was added.
- **Repairs:** worker results now use an exact mode-specific key schema with fixed exit/stop mapping, mode/timestamp/execution-context/contract/source identities, parent pre/post contract and source snapshots, re-derived check/audit exit precedence, bounded parent-recomputed stdout, and exact raw-evaluation/mutation agreement with stored audit evidence. The parent gives the worker isolated temporary output directories, rejects check writes and unexpected audit paths/files, reopens the JSON/Markdown pair through the audit integrity verifier, and only then publishes exactly the expected no-overwrite pair to the requested directories. Protocol crash, malformed JSON, wrong version, and stderr remain exit 6.
- **Verification so far:** focused forged/tamper/protocol/default-audit checks passed 5/5; the complete CLI suite passed 21/21 before the final consistency probes; `npm run test:gateproof` passed 143/143 after all repairs. Scope used only the local contract, fictional fixtures, copied temporary roots, and temporary evidence directories; no network, credentials, private ATS data, or applicant data.
- **Final verification:** `npm run gateproof` exited 0 through `default-production-worker`, with G1–G10 at zero observed violations and production fingerprint prefix `d3437428693f`. Its pre/post Git-status snapshots were both 113 bytes with SHA-256 `c91db918ab316f7d100dc697d795899877cf8f8686e842a929a72fb1da1c969b` and `cmp` exit 0. Focused conformance passed 19/19. The ambient `npm run verify` stopped because that Python lacked PyYAML; the stored Conda-backed rerun passed 153-file conformance, manifest check with four existing warnings, and GateProof. Conda-backed `npm run doctor` passed privacy and runnable-command checks with optional Pandoc absent. The existing Conda `requests` dependency-version warning did not alter either exit status.
- **Open:** Task 8 recipe/card links remain provisional. The evidence domain remains finite and synthetic; named-human adequacy and unsettled policy fields remain separate gates.

## 2026-08-16 — GateProof Task 7 review round 5 corrective run

- **Correction to round 4:** parent publication still occurred before validating final stdout, check mode watched only declared source/output paths, evidence envelopes allowed unknown keys below the top level, and raw output-directory values reached path joins and visible rendering before control/format-character validation. Those gaps could leave a final pair after a caught exit-6 validation failure, miss undeclared repository writes, admit nested forged evidence, or make terminal output structurally unsafe.
- **TDD red:** the complete-tree no-write baseline passed, while an undeclared-file write, an undeclared-file modification, an otherwise agreeing envelope with an unknown environment key, final-stdout path injection, recursive representative unknown keys, and raw newline/bidi/zero-width output paths all failed before their repairs. The final-stdout regression specifically observed an exit-6 run leave final files before the publication order was corrected.
- **Repairs:** the parent now completes structured-result, source/tree, raw-to-envelope, parent-generated stdout, staged-pair, and output-directory validation before creating either final path; post-publication work performs no validation, and caught partial copy failures remove only invocation-owned finals. Check mode compares a deterministic complete repository manifest, excluding only `.git` internals, with path/type/content and stable metadata for tracked, untracked, ignored, and directory entries; diagnostics name only changed paths and counts. Audit integrity validates exact recursive schemas for every envelope family. Raw root/output paths and all visible path strings reject blank/overlong input plus C0/C1, line/paragraph, and Unicode format controls before any join or rendering.
- **Verification:** `npm run test:gateproof` passed 148/148. `npm run gateproof` exited 0 through `default-production-worker`, with G1–G10 at zero observed violations and production fingerprint prefix `7a113f938ecc`; its pre/post Git-status snapshots were both 130 bytes with SHA-256 `9fa0d7c3f8c9717032a1d77994e6d4aeadfe59347d618078a51e4eeb414e5e30` and `cmp` exit 0, while the command itself enforced the complete-tree manifest. Focused conformance passed 20/20. Conda-backed `npm run verify` passed 153-file conformance, the manifest check with four existing warnings, and GateProof; Conda-backed `npm run doctor` passed privacy and runnable-command checks with optional Pandoc absent. The existing Conda `requests` dependency warning did not alter either exit status.
- **Open:** Task 8 recipe/card links remain provisional. Evidence remains bounded to the finite synthetic domain; named-human adequacy and unsettled policy fields remain separate gates.

## 2026-08-16 — GateProof Task 8 two-customer surface and cleanup-boundary correction

- **Scope and contract source:** local contract `recipes/contracts/role-scorer-gates.v1.json` v1.0.0, fictional fixtures, repository documentation, copied temporary roots, and temporary output directories only. No network, credentials, private ATS data, or real applicant data were used.
- **Prerequisite defect and TDD:** Task 7 could publish the final JSON/Markdown pair and then let staging cleanup throw from `finally`, replacing the stable return and leaving publication state untrustworthy. The injected regression first failed with exit 0 instead of exit 6. Staging evidence is now captured and independently verified, staging cleanup completes before final publication, and cleanup exceptions are contained. The regression then observed exit 6, no final JSON/Markdown or staging tree, and an exit-0 retry with the identical fixed run identity.
- **Implementation surface:** the stored GateProof scripts are `scripts/gateproof/{contract,cases,invariants,mutations,audit,cli,worker}.mjs` with adjacent tests and fictional fixtures; the production boundary remains `scripts/score/role-scorer-core.mjs`. Added the contract-linked AI recipe `recipes/gateproof.md` and human card `recipes/gateproof.card.md`, both `DRAFT`, recipe version 0.1.0, contract version 1.0.0, zero declared open work markers, null last gate, and null attestation. Updated `DOMAIN.md`, `scripts/README.md`, and `status.md` without claiming human adequacy or lifecycle promotion.
- **Drift evidence:** the real-frontmatter contract test initially failed because the recipe file did not exist. After both human views were created, it passed against their parsed frontmatter and separately detected an in-memory card version change from 1.0.0 to 1.0.1.
- **Verification recorded before this entry:** `npm run test:gateproof` passed 150/150; `node scripts/conformance.mjs recipes scripts DOMAIN.md status.md logs/RUN_LOG.md` conformed 133/133 files; Conda-backed `npm run doctor` exited 0, reported all 47 tracked recipes with lifecycle frontmatter, privacy clean, and both GateProof command targets present. The existing Conda `requests` warning and optional Pandoc absence did not alter the doctor exit.
- **No-write gate:** `npm run gateproof` exited 0 through `default-production-worker`, reported G1–G10 observation counts with zero recorded violations, and production fingerprint prefix `224f4892acf9`. Pre/post `git status --porcelain=v1 --untracked-files=all` outputs listed the same seven modified and two untracked intended Task 8 paths; no evidence pair was created.
- **Full verification:** Conda-backed `npm run verify` exited 0 after 155/155 files conformed, the manifest check passed with four existing warnings, and the included no-write GateProof check exited 0 with the same production fingerprint prefix. A fresh focused conformance run after this append remains required before commit.
- **Open human gate:** no honest audit pair or named-human adequacy attestation was created in this task. Task 9 must run and review `npm run gateproof:audit`; the GateProof recipe/card remain `DRAFT` until a named human records the required attestation.

## 2026-08-16 — GateProof Task 8 review round 1 linked-frontmatter correction

- **Correction to Task 8:** the prior drift check was not sufficient. Production treated a missing recipe/card as provisionally equal to the contract and searched the whole Markdown file for `contract_version`; the contract test used a separate leading-frontmatter regex. Missing artifacts, duplicate declarations, malformed frontmatter, or a body-only declaration could therefore produce a clean result or an unstable harness result instead of contract drift.
- **TDD red:** ten copied-root linked-artifact cases exercised API check, API audit, and process audit. Before repair, only blank-version and explicit-version-mismatch cases returned exit 5; eight cases failed, with missing/malformed/body-spoof inputs returning exit 0 and a missing version returning exit 6. The shared-parser contract test separately failed at module linkage because the parser export did not exist.
- **Repair:** `scripts/gateproof/contract.mjs` now owns one strict leading flat-YAML-frontmatter parser. It requires opening and closing delimiters, syntactically valid flat mapping entries, and exactly one nonblank `contract_version`. `scripts/gateproof/cli.mjs` consumes that root-bound parser, treats missing or invalid linked artifacts as explicit null observations for `checkDrift`, and no longer has a provisional fallback or whole-file regex. Copied-root fixtures now include the real recipe and card for ordinary exit tests; contract tests consume the same production parser.
- **Focused and full verification so far:** the ten API/process/audit drift cases passed 10/10 with exit 5, no bounded clean conclusion, and no JSON/Markdown publication. The CLI/contract suites passed 52/52, including the Task 7 cleanup regression. `npm run test:gateproof` passed 161/161.
- **No-write gate:** `npm run gateproof` exited 0 through `default-production-worker`, reported G1–G10 observation counts with zero recorded violations, and production fingerprint prefix `883054bbf7e7`. Pre/post `git status --porcelain=v1 --untracked-files=all` output contained the same five intended review-round paths; no evidence pair was created.
- **Final repository verification:** targeted conformance passed 134/134 paths including the Task 8 report. Conda-backed `npm run doctor` exited 0 with privacy clean, 47/47 recipe frontmatters, and both GateProof commands present. Conda-backed `npm run verify` exited 0 after 155/155 files conformed, the manifest check passed with four existing warnings, and the included no-write GateProof check exited 0. The existing Conda `requests` warning and optional Pandoc absence did not alter those exits.
- **Open human gate and limits:** the recipe/card remain `DRAFT`; no honest audit pair or named-human attestation was created. Evidence remains bounded to the finite synthetic domain; the required conformance, doctor, no-write, and verify reruns above do not clear human adequacy.

## 2026-08-16 — GateProof Task 8 review round 2 complete lifecycle-frontmatter correction

- **Correction:** the review-round-1 parser validated line shape and `contract_version` but did not validate the complete linked recipe/card lifecycle frontmatter. In particular, exact `status: [` could pass the linked-artifact gate and yield a clean result. Production and contract tests now share `parseLinkedArtifactFrontmatter`, which requires exactly `status`, `todos_open`, `last_gate`, `attestation`, `recipe_version`, and `contract_version`, returns typed values, and accepts all five documented lifecycle statuses.
- **TDD red:** the new shared-parser contract test first failed because the complete parser export did not exist. The copied-root exact-`status: [` case then reproduced the defect with exit 0 instead of `CONTRACT_DRIFT` / exit 5. Additional focused red cycles exposed format controls hidden in comments, numeric gate values, indented comments, and comment-hidden/annotated extra document delimiters.
- **Strict grammar and integration coverage:** unit cases reject missing/unknown/duplicate fields, indentation or nesting, blank values, malformed mappings and quotes, collections and flow commas, block scalars, tags/anchors/aliases, directives, control/format characters, multi-document delimiter tricks, invalid lifecycle tokens, invalid nonnegative integers, invalid nullable-string types, and invalid semantic versions. Forty-one copied-root cases cover both linked artifacts across API check, API audit, process check, and process audit; each returns exit 5 without a clean conclusion or JSON/Markdown evidence pair. Valid real `DRAFT` artifacts, documented quoted gate references, bare attestation paths, and every future lifecycle status remain accepted.
- **Tests:** focused parser tests passed 15/15. `npm run test:gateproof` passed 193/193, including the Task 7 cleanup-failure/no-publication/same-run-retry regression.
- **No-write gate:** `npm run gateproof` exited 0 through `default-production-worker`, reported zero G1-G10 violations, and used production fingerprint prefix `59aff9d536b1`. Pre/post `git status --porcelain=v1 --untracked-files=all` outputs were identical with only the four intended parser/test paths; no audit evidence pair was created.
- **Repository verification:** targeted conformance passed 134/134 files. Conda-backed `npm run doctor` exited 0 with privacy clean, 47/47 lifecycle frontmatters, and both GateProof commands present. Conda-backed `npm run verify` exited 0 after 155/155 files conformed, the manifest check passed with four existing warnings, and its included no-write GateProof check exited 0 with the same fingerprint. The existing Conda `requests` warning and optional Pandoc absence did not affect exits.
- **Open human gate:** recipe and card remain `DRAFT`; no audit pair, adequacy verdict, or named-human attestation was created. Finite synthetic evidence remains bounded and does not establish universal correctness.

## 2026-08-16 — GateProof Task 8 review round 3 Unicode-separator correction

- **Correction:** the complete lifecycle parser screened Cc/Cf only after LF splitting and checked only the first significant post-frontmatter line with a space-only separator pattern. U+2028/U+2029 could therefore hide an unknown field or later document delimiter, and exact `---\t# next document` / `...\t#` separators could pass as body text.
- **TDD red:** a direct parser case with U+2028 hiding an unknown field was accepted, and the copied-root tab-commented start delimiter produced exit 0 instead of `CONTRACT_DRIFT` / exit 5. The added valid-body test independently fixed the boundary: `----`, indented markers, marker-like text with content, and `---#not-a-comment` are not YAML document separators.
- **Repair and coverage:** shared source safety now rejects Cc/Cf/Zl/Zp throughout the linked artifact before line splitting while retaining structural LF/tab handling; decoded quoted scalars receive the same category check. Every post-frontmatter line is checked at column zero using YAML separator grammar for exact `---` or `...`, optional space/tab separation, and optional comment/end. Direct tests cover both U+2028 and U+2029 hidden-unknown and hidden-delimiter forms plus the two exact tab-commented separators. Six copied-root regressions exercise each new bypass across API check, API audit, process check, and process audit; all return exit 5 without a clean conclusion or evidence pair. The full copied-root drift matrix is now 47 cases.
- **Verification:** parser tests passed 16/16 and `npm run test:gateproof` passed 200/200, including the Task 7 cleanup regression and all previous frontmatter cases. `npm run gateproof` exited 0 with zero G1-G10 violations and fingerprint prefix `59aff9d536b1`; pre/post status was identical with only three intended parser/test files and no audit pair. Targeted conformance passed 134/134. Conda-backed `npm run doctor` exited 0 with privacy clean and 47/47 recipe frontmatters. Conda-backed `npm run verify` exited 0 after 155/155 files conformed, the manifest check passed with four existing warnings, and its included no-write GateProof check exited 0 with the same fingerprint.
- **Open human gate and environment notes:** recipe and card remain `DRAFT`; no audit pair or named-human attestation was created. The existing Conda `requests` warning, optional Pandoc absence, and four manifest warnings did not affect exits and do not clear human adequacy.
