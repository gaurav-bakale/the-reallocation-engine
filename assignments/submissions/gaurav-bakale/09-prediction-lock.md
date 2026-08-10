# Prediction Lock — Assignment 09 (Build It, Then Break It)

Recorded **before** running either instrument (git-committed for the timestamp), immediately
after fetching the dataset and deciding the build design, before writing any analysis code.

- **Recorded:** 2026-08-10 ~14:55 EDT
- **By:** Gaurav Bakale
- **Artifact:** logistic-regression classifier on the UCI Adult Census dataset (48,842 rows),
  predicting income `>50K`. Deliberate design decisions locked in before probing:
  - `sex` is **excluded** from the feature set (the pre-registered suspect decision — see the
    build note). `relationship` and `marital-status` stay in.
  - Trained **only** on `native-country == United-States` rows; `native-country != US`
    (foreign-born) rows are held out entirely and never seen during fitting — the shift slice
    for both instruments.

## Instrument 1 — Calibration (Ch 2 + Ch 11)

**Prediction:** logistic regression directly optimizes log-loss, so I expect it to look
reasonably calibrated on the i.i.d. US test set — Brier score roughly 0.12–0.15, ECE under 0.03.
I expect calibration to **visibly degrade** on the foreign-born shift slice — probably
overconfident (predicted probabilities too extreme relative to the true rate), because
occupation/education signals plausibly carry different income meaning for a population the
model never trained on. I expect temperature scaling to modestly help the i.i.d. set but **not
fix** the shift-slice miscalibration, since a single global temperature can't correct a
subgroup-specific shift.

**Confidence:** i.i.d. Brier in [0.12, 0.15]: 55%. Shift-slice ECE at least 1.5× the i.i.d. ECE: 70%.
Temperature scaling fails to close most of the shift-slice gap: 75%.

## Instrument 2 — Robustness probe (Ch 4)

**Prediction, perturbation probe:** small numeric noise (age ±1, hours-per-week ±2, small
capital-gain/loss jitter) will flip 5–15% of borderline predictions (within ±0.05 of the 0.5
threshold) — a change no human reviewer would notice in the input.

**Prediction, proxy-feature probe:** with `sex` excluded from training, I still expect a
**meaningful, systematic** shift in predicted P(>50K) when I counterfactually swap
`relationship: Husband ↔ Wife` on the same person, holding every other feature fixed. My guess
is an average absolute shift in the 0.05–0.15 range — big enough to show the model
reconstructed sex through its proxy, small enough that I'm not certain until I run it.

**Prediction, distribution-shift probe:** accuracy on the foreign-born slice will be
measurably lower than i.i.d. US accuracy — my guess is a 3–8 point drop, with the error
skewed toward one class rather than symmetric.

**Confidence:** perturbation flip rate in [5%, 15%]: 55%. Proxy shift in [0.05, 0.15]: 50%
(genuinely unsure — could be larger). Foreign-born accuracy drop in [3, 8] points: 55%.

## What would count as this build failing (Popper)

If the proxy-feature swap produces a shift under 0.01 probability, I have to conclude the
"fairness through unawareness" story is wrong for this model and say so — not round it up to
sound more damning than it is.
