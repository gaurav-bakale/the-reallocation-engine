# Frictional Journal — Assignment 07 (The Reallocation Engine, Audited)

## Prediction — BEFORE the build

- **Recorded:** 2026-07-27 12:29 EDT (committed to git before `scripts/allocate/` exists;
  the commit hash is the timestamp evidence)
- **By:** Gaurav Bakale
- **What I'm about to build:** an hour-allocator on top of the existing gig scorer — it takes
  the 136-gig combined dataset (RemoteOK + Remotive) and reallocates my 10 weekly bidding
  hours across postings, with Monte-Carlo uncertainty and a hard-stop approval gate.

### What I expect the hardest failure to be

The `ai_fit` signal. It carries the largest weight (0.45) and it is a keyword heuristic, not
a real judgment — in the last assignment it marked a "Head of Sales" role as Apply. I expect
the allocation to be dominated by that one noisy term, so gigs in the middle of the ranking
will swap places under small weight perturbations and the "move hours from A to B"
recommendation will be unstable exactly where it matters most (the margin between the last
funded gig and the first unfunded one).

### A second, data-shaped prediction

79% of the combined dataset states no pay (107/136). The scorer gives unstated pay a neutral
0.4, so I predict the engine will systematically funnel hours toward the 29 postings that
state a salary — not because they are better gigs, but because they are *visible*. Postings
from sources that omit pay get starved. That is the bias mechanism I expect the audit to
confirm.

### How causally valid do I expect the engine to be?

Not causal. The composite score is an observational proxy for "worth bidding on" — I have
zero outcome data (no record of which proposals ever won work), so the engine cannot know
whether moving an hour to gig B produces a better outcome; it only knows B scores higher on
correlated signals. I expect my Rung-2/Rung-3 answers to conclude: **correlation dressed as
causation, gated by human judgment.**

### Confidence (numbers)

- Allocation flips among mid-rank gigs under a ±20% weight perturbation: **80%**
- The pay-visibility bias shows up quantitatively in the fairness check: **75%**
- Honest causal verdict ends up "observational only / Rung 1": **90%**
- The allocator itself runs end-to-end tonight without a rewrite: **70%**

## Reflection — AFTER the build

*(to be written immediately after the worked run — intentionally empty at prediction time)*
