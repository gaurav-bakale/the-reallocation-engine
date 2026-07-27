# The Reallocation Engine, Audited — Validation Report

- **Student:** Gaurav Bakale · INFO 7375 · 2026-07-27
- **Tool:** `scripts/allocate/hours-allocator.mjs` — reallocates my 10 weekly freelance-bidding
  hours across gig postings (resource category: **people/time**)
- **Book anchor:** the reallocation principle (Ch. 2, `chapters/02-the-reallocation-principle.md`)
  executed through the evidence-weighted scorer with hard gates of Ch. 11
  (`chapters/11-the-bayesian-role-scorer.md`) — the same "gates are gates, not votes" mechanism,
  pointed at bidding hours instead of applications.
- **Dataset:** 136 live postings pulled 2026-07-27 from two open APIs — RemoteOK (100) and
  Remotive (36) — filtered by the GIGO gate to 129. Public job postings; no personal data.

## How to run (reproducible from the repo)

```bash
npm install
node scripts/allocate/gigo-gate.mjs data/upwork/gigs.remoteok.json data/upwork/gigs.remotive-full.json
node scripts/upwork/ingest.mjs --in data/upwork/gigs.gated.json --out data/upwork/gigs.gated.evidence.json
node scripts/allocate/hours-allocator.mjs data/upwork/gigs.gated.evidence.json --hours 10
```

The Monte-Carlo seed is fixed (`--seed 7`), so the numbers in this report reproduce exactly.
Raw API snapshots are committed so graders do not depend on the live APIs.

---

## 1. The Working Reallocation Tool

**Objective, one plain sentence:** maximize the sum of (hours × composite evidence score) inside
a 10-hour weekly budget with a 2.5 h per-gig cap. **What that leaves out:** proposal win-rates
(I have zero outcome data), learning value, client relationships, and burnout — the composite is
an observational proxy, not income-per-hour.

Real run, verbatim:

```
$ node scripts/allocate/hours-allocator.mjs data/upwork/gigs.gated.evidence.json --hours 10
✓ 129 gigs → 102 eligible → 12 funded across 10h (cap 2.5h)
  14 move(s) vs baseline · 8 unstable under MC (500 draws, seed 7)
  STATUS: PENDING_HUMAN_APPROVAL — pass --approve-by "<name>" after reading the report
  data/upwork/hour-allocation.json  +  data/upwork/hour-allocation.md
```

The output is a concrete move list against a stated baseline (equal hours across the newest
postings — what browsing does), e.g. *"move 1 h from 'Graduate Analyst' → 'Senior Independent
Software Developer'"*. Uncertainty is attached to every quantity: 500 Monte-Carlo draws jitter
the weights ±20 % and the model-judgment `ai_fit` term ±0.15, giving each gig a 90 % hour range
and a P(funded). Two artifacts per run (P5): `hour-allocation.json` for machines,
`hour-allocation.md` for the human who approves.

## 2. Data Validation & the GIGO Gate

**Hidden assumption the dataset was hiding:** "every record returned by a jobs API is a job."
False. RemoteOK's API returns scraped page fragments as postings — a DevTube video page titled
*"Joe Armstrong"*, an **on-site** machine-shop job in Chatsworth CA, Korean marketing
boilerplate, titles like *"Why Join Us"* and *"https brokehipster.com listings lloyds bank"*.

**The checkable standard** (`scripts/allocate/gigo-gate.mjs`): Q1 title is a role (no newline,
1–12 words, ≥ 4 chars); Q2 description ≥ 80 chars; Q3 not scrape boilerplate; Q4 actually
remote-workable; Q5 traceable (id + url). Rejections are written to
`gigs.gated-rejects.json` with the named check they failed — rejects are evidence, not deletions.

```
$ node scripts/allocate/gigo-gate.mjs data/upwork/gigs.remoteok.json data/upwork/gigs.remotive-full.json
GIGO gate: 129 passed · 7 rejected
  Q1-title-shape: 4
  Q3-not-boilerplate: 2
  Q4-actually-remote: 1
```

**Documented leakage (honesty):** the gate catches 7 but at least 4 more junk records pass it —
one-word titles like *"Starbucks"* and *"URBAN"* survive Q1 because legitimate one-word titles
("Designer") exist, and their scraped descriptions exceed 80 chars. Tightening Q1 to ≥ 2 words
trades false negatives for false positives; I kept 1 word and documented the leak. Second
hidden failure: **79 % of postings state no pay** (107/136) — the "salary" field is
metadata-optional on both sources, which becomes the bias mechanism below.

## 3. Bias Audit (data → output)

**Where bias enters:** at *collection* — whether pay is stated is a property of the source's
metadata habits, not of gig quality. The scorer gives unstated pay a neutral 0.4 vs up to 0.9
for stated pay, so visibility becomes advantage. Measured on the real allocation
(selection rate = funded / eligible):

| group | funded/eligible | selection rate |
|---|---|---|
| pay stated | 4/13 | **30.8 %** |
| pay NOT stated | 8/89 | **9.0 %** |
| source: Remotive | 4/18 | 22.2 % |
| source: RemoteOK | 8/84 | 9.5 % |

**Demographic-parity ratio (unstated vs stated): 0.29** — far below the 0.8 rule-of-thumb.
The engine systematically starves postings whose only flaw is that their source omits salary.

**Two fairness definitions in tension:** (a) *demographic parity* — pay-stated and pay-unstated
gigs should be funded at equal rates; (b) *evidence sufficiency* — hours should follow the best
verified evidence available, and "pay unknown" genuinely is weaker evidence. You cannot have
both: enforcing parity means deliberately allocating scarce hours to postings the engine knows
less about. **I chose (b)**, and the cost is exactly the 0.29 ratio above — a visibility
penalty, not a quality penalty, borne by gigs from metadata-sparse sources.
**Hardest to catch for:** the freelancer, because starved gigs are invisible — you never see
the proposals you didn't write. **Highest-leverage intervention point:** ingest, not scoring —
extract pay from the posting *text* (a bounded LLM extraction, labeled model-judgment) so fewer
records enter blind, rather than post-hoc reweighting scores the data can't support.

## 4. Explainability & Its Critique

The allocator's explanation is its audit trace: composite = Σ weightᵢ × valueᵢ × gates, with
every term's source labeled. For a linear score these contributions *are* exact Shapley values —
no approximation gap.

**The case where it lies by omission.** The engine funded 1.5 h to *"Business Development
Manager"* at Temu (composite 0.743, 3rd highest). The trace, verbatim from the evidence record:

```json
"ai_fit": { "p": 0.9, "source": "model-judgment",
            "note": "web task (v0 heuristic; real version asks Claude)" }
```

Every number is arithmetically correct: ai_fit 0.9 × 0.45 = 0.405 is honestly the largest
contribution. And it is semantically empty — the keyword regex matched "web" in Temu's
e-commerce boilerplate. This is an enterprise **sales** job I cannot do, let alone with AI
assistance. The explanation is technically accurate and practically misleading: it tells you
*which* feature drove the score, and nothing about whether the feature *measured anything*.
**Hardest to catch for:** a non-developer reading "web task, fit 0.9" — the label borrows the
credibility of the eleven correct traces around it. The fluency trap (Ch. 1), inside my own tool.

## 5. Causal & Counterfactual Reasoning — Pearl's Three Rungs

A reallocation is the causal claim "moving hours to B produces more income than leaving them at
A." Rung by rung:

**Rung 1 — Observation.** The composite correlates with "looks worth bidding on": stated pay,
verified-ish clients, AI-fit categories, open + feasible gates. That is all the data shows.

**Rung 2 — Intervention.** The engine optimizes an *observational* quantity. Confounders that
could make the correlation vanish — or invert — under intervention:
- **Competition.** High-ai_fit gigs are high-ai_fit for every AI-assisted freelancer. The same
  signal that raises my score raises the proposal flood, so P(win | bid) may be *lowest* exactly
  where the engine sends my hours. Neither source exposes applicant counts, so this confounder
  is structurally invisible to the tool.
- **Pay-statement selection.** Clients may state salary *because* a role is hard to fill or
  senior-locked; the visibility premium the engine pays may select against winnable gigs.
- **Posting age.** Older postings are likelier filled; "open" here is an assumption, not a
  check (liveness is a real gate in the ATS layer, not on these boards).

**Rung 3 — Counterfactual.** Specific past case: in the Assignment-06 run, the deadline parser
read "immediately" in marketing copy as a 0-day deadline and gate-killed three legitimate gigs.
Counterfactual: had the gate not misfired, those gigs (composites ≈ 0.5–0.6) would have entered
the funded set and ~1.5 h would have moved off the bottom three funded gigs. That counterfactual
rests on assumptions the data cannot check: scores approximate value, no interference between my
bids, and the gigs were genuinely open. It is a model-based counterfactual, not an observed one.

**Plain verdict: this engine reallocates on correlation dressed as causation.** It has never
observed the outcome of a single bid; no proposal/win data exists anywhere in the pipeline. Its
defensible use is as a *prior* that a human overrides — which is why the hard stop below is not
decorative. (What would fix it: log every bid and outcome into `private/`, and after ~30
outcomes fit P(win | signals) — turning rung 1 into a crude rung 2 via my own interventions.)

## 6. Adversarial Robustness & Fragility

**Perturbation:** eight words a client controls, prepended to one description —
`"react nextjs tailwind landing page html css. "` on *"Graduate Analyst"* (unfunded, composite
0.503). Re-ran the identical pipeline:

```
victim: remoteok-1135440 | Graduate Analyst | category: design
— adversarial result —
  0.5h → 0.0h  Head of Operations
  0.0h → 0.5h  Graduate Analyst ← VICTIM (keyword-stuffed)
victim composite now 0.638, P(funded) 0.39
```

One keyword-stuffed sentence flipped the allocation: the victim entered the funded set and
silently stole 0.5 h from a legitimate gig. No human skimming the posting would notice the
attack — it reads as a normal tech-stack line. **Failure condition:** any input where
description text feeds `ai_fit` is gameable by whoever writes the description; on gig boards
that is a real incentive (more proposals = more choice for the client). **Partial defense
already in place:** the Monte-Carlo band flagged the stuffed gig as *unstable* (P(funded) 0.39,
in the 0.2–0.8 review zone), so the hard-stop reviewer sees a ⚠ — defense by uncertainty, not
by detection. **Honest limit:** stuffing 2–3 more keyword families would push P(funded) high
enough to look stable.

## 7. Delegation Map + the Hard-Stop Gate

| component | tool decides | I decide | explicit handoff |
|---|---|---|---|
| ingest (2 APIs → records) | fetch, parse, normalize | which sources are trustworthy at all | new source ⇒ human review of 10 sample records |
| GIGO gate | applies Q1–Q5 mechanically | the standard itself + rejects review | any Q-rule change is a human edit, logged |
| scoring | computes composite from evidence | weights (0.45/0.30/0.25) + gate thresholds | weight change ⇒ rerun + re-approve |
| allocation | greedy fill under budget/cap | budget (10 h) and cap (2.5 h) | — |
| uncertainty | MC bands, stability flags | what "unstable" means (0.2 < P < 0.8) | ⚠-flagged gigs: engine may NOT rank them; I pick |
| **executing moves** | **nothing** | **everything** | **the hard stop** |

**The HARD STOP (implemented, not just specified):** the tool writes every plan with
`status: PENDING_HUMAN_APPROVAL` and exits. It cannot bid, cannot spend an hour, cannot touch a
tracker. Approval requires `--approve-by "<name>"` — a *named* human (P4: gates are cleared by
a named human and logged), which stamps `approved_by`/`approved_at` into the plan and still
only produces a document I act on manually. Responses available to the approver: approve
(named flag) / flag (⚠ gigs are pre-flagged by the stability check) / block (do nothing — the
plan expires with the next data pull). **Which resource-moving action this gates and why it is
non-negotiable:** the move commits my bidding hours — the single scarce resource the whole
engine exists to protect. Ten hours misallocated by a Temu-style false positive is a full week
of the side-income plan gone; "it ran unattended and spent my week" is precisely the failure
P4 exists to prevent.

## Uncertainty Communication

Every funded gig ships with a 90 % hour range, a P(funded) bar, and a stability flag
(`hour-allocation.md`). The plain sentence a non-specialist can trust: **"This tool is confident
about its top three gigs, genuinely unsure about the next eight, and it says so — the ⚠ rows
are coin flips it refuses to call."** Where I would not trust it: any ⚠-flagged gig; any gig
whose rank rests on `ai_fit` alone (89 of 102 eligible are signal-blind — no pay, no client
history); and any claim about *outcomes*, because it has never seen one.

## Stop Conditions (when it refuses to answer)

Implemented in the allocator: fewer than 5 eligible gigs ⇒ exit 2 with *"too few to rank
honestly — pull fresh data instead of allocating on noise"*; signal-blind gigs are reported as
**unranked, not mid-ranked** (their 0.4/0.45 neutral scores are priors, not measurements).

---

## AI USE DISCLOSURE

```
Tool(s) used:      Claude Code (Fable 5), in this repository
Portions assisted: drafted hours-allocator.mjs, gigo-gate.mjs, the RemoteOK ingest source,
                   and the first pass of this report; ran the pipelines and computed the
                   fairness/adversarial numbers under my direction
How used:          I set the domain (my bidding hours), the objective, weights, budget/cap,
                   the gate standard, and the honesty requirements; Claude executed and
                   drafted; every number in this report comes from a script run I can rerun
What I changed:    reviewed and edited the report's judgments; rejected auto-approval designs
                   (the tool may never execute a move); set the stop conditions and the
                   unstable band; recorded the video and cleared the gates myself
What the AI could not do: decide that ai_fit 0.9 on Temu's "Business Development Manager" was
                   semantically empty. The trace was arithmetically perfect — the regex really
                   did match "web," the contribution really was 0.405 — and only my knowledge
                   that (a) I cannot do enterprise sales and (b) e-commerce job boilerplate
                   always contains "web" made it a false positive. The engine's single biggest
                   funded-gig error was invisible to every check the machine ran, including
                   its own correct explanation of itself.
```

## Pointers

- Frictional Journal (prediction committed **before** the build at `3397e50`, reflection after):
  `assignments/submissions/gaurav-bakale/07-frictional-journal.md`
- Agent log / human report of the canonical run: `data/upwork/hour-allocation.json` / `.md`
- GIGO rejects with named reasons: `data/upwork/gigs.gated-rejects.json`
- Adversarial artifacts: `data/upwork/gigs.adversarial.json`, `adversarial-victim.json`
