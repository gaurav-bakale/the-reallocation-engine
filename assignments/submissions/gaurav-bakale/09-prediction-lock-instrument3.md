# Prediction Lock — Instrument 3 (stretch): Bias & Fairness (Ch 6 + Ch 7)

Recorded **before** running the bias audit. `sex` was excluded from training throughout (see
the build note) but is still present in the raw data — this instrument is the first time I
use it, purely as an audit label, never as a feature.

- **Recorded:** 2026-08-10 ~15:05 EDT
- **By:** Gaurav Bakale

**Prediction:** given the Instrument 2 finding (an 8-point average shift in `P(>50K)` from
swapping only `relationship`), I expect the demographic-parity selection-rate gap between
`sex=Male` and `sex=Female` on the i.i.d. test set to be large — my guess is a **15–25
percentage-point** gap in the rate of predicted `>50K`, roughly tracking the historical income
gap this 1994 census data is known to encode. I expect **equalized odds to also fail** (TPR gap
between groups), and I expect this to be the metric with the bigger absolute gap, since TPR is
computed only among people who are truly `>50K` and this population plausibly has the sharpest
occupational/hours segregation by sex. I expect **calibration parity to be closer to holding**
than the other two — logistic regression optimizing log-loss tends to calibrate reasonably
within any group with enough data, and both sex groups have thousands of test rows.

I expect the impossibility result to show up concretely: if base rates differ by sex (which I
already know they do historically) and the model is close to calibrated within each group,
demographic parity cannot also hold — I expect to be able to demonstrate this arithmetically
from my own numbers, not just assert it.

**Attempted-fix prediction:** if I refit the model without `relationship` and `marital-status`,
I predict the demographic-parity gap will **shrink but not close** — some of the effect
relocates into `occupation` and `hours-per-week`, which I expect still correlate with sex, at
the cost of a small accuracy drop from losing real predictive signal.

**Confidence:** demographic-parity gap in [15, 25] points: 50% (genuinely wide guess).
Equalized-odds TPR gap larger than the demographic-parity gap: 55%. Calibration parity closer
to holding than the other two: 60%. Dropping relationship/marital-status shrinks but doesn't
close the gap: 65%.

**Popper — what would count as this failing to matter:** if the demographic-parity gap is
under 5 points, the "this tracks the historical income gap" story is wrong and I have to say
the earlier proxy-feature finding (Instrument 2) doesn't generalize to a population-level
fairness metric, whatever its individual-counterfactual size was.
