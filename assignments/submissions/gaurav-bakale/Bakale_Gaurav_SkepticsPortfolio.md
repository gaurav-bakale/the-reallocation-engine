# The Skeptic's Portfolio — Bakale, Gaurav — INFO 7375 Assignment 09

A logistic-regression income classifier, built once and then audited against my own work
using two instruments: **Calibration** and **Robustness probes**. Both instruments found real
problems in a model I built and, for a while, believed was fine.

## Contents of this portfolio

| deliverable | file |
|---|---|
| Build note (artifact + pre-registered suspect decision) | [`09-build-note.md`](09-build-note.md) |
| Prediction-lock (dated, before + after each instrument) | [`09-prediction-lock.md`](09-prediction-lock.md) |
| Instrument 1 — Calibration | [`09-instrument-calibration.md`](09-instrument-calibration.md) |
| Instrument 2 — Robustness probe | [`09-instrument-robustness.md`](09-instrument-robustness.md) |
| Instrument 3 (stretch) — Bias & Fairness | [`09-instrument-bias-fairness.md`](09-instrument-bias-fairness.md) · prediction-lock: [`09-prediction-lock-instrument3.md`](09-prediction-lock-instrument3.md) |
| The confession | [`09-confession.md`](09-confession.md) |
| Closing note (change-of-mind, reproducibility, three-layer doc, verb audit) | [`09-closing-note.md`](09-closing-note.md) |
| The artifact | [`../../../scripts/skeptic-portfolio/build_and_probe.py`](../../../scripts/skeptic-portfolio/build_and_probe.py) |
| Data + computed results + plots | `data/skeptic-portfolio/` (`adult_census.csv`, `results.json`, `reliability_*.png`) |

## The one-paragraph version

I trained a small classifier to predict income from US Census data, deliberately excluding
`sex` as a feature while keeping `relationship` and `marital-status` — a real, common
"fairness through unawareness" decision, and the thing I flagged in the build note as the
decision I was least sure about. The **Calibration** instrument found that the model's
confidence collapses (ECE 4.9× worse) on a population it never trained on — foreign-born
respondents — even though its plain accuracy on that same population is actually *fine*, which
is precisely the "catch the decorative number" moment the assignment is built to surface: the
easy metric said nothing was wrong. The **Robustness probe** instrument found that flipping
only the coded `relationship` role (Husband↔Wife), with every other real attribute of the
person held fixed, moves the model's predicted income probability by 8 percentage points on
average — direct, measured proof that excluding `sex` did not stop the model from reconstructing
its effect. Both predictions were locked in writing, dated, and committed to git *before* either
instrument ran (`git log` shows the prediction-lock commit predates the results); one prediction
about magnitude undershot reality, one about *where* the shift-slice failure would show up was
wrong in an informative way, and both are reported as the surprises they were.

**Stretch — Instrument 3 (Bias & Fairness):** since `sex` was excluded from training but still
sits in the raw data, I used it purely as an audit label (never a feature) to compute
demographic parity, equalized odds, and calibration parity on the same model. Demographic
parity fails by 17.1 points — almost exactly the 19.6-point base-rate gap already in the label —
while calibration parity nearly holds (0.8-point gap), a clean, own-numbers demonstration of the
classic impossibility result. I then tested an actual fix (dropping `relationship` and
`marital-status`): it closed 46% of the demographic-parity gap, cost 3.9 points of accuracy, and
made equalized odds *worse* — real evidence for the confession's "fix + residual risk," not a
declined attempt.

**Run it:** `python3 scripts/skeptic-portfolio/build_and_probe.py` — deterministic, no network
required after the one-time dataset cache, reproduces every number in this portfolio.
