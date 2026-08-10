# Instrument 3 (stretch) — Bias & Fairness (Ch 6 + Ch 7)

**Prediction-lock:** recorded 2026-08-10 ~15:05 EDT, committed at `d352fbe`, before this audit
ran. Full text in `09-prediction-lock-instrument3.md`.

`sex` was excluded from training for the entire build (see the build note and Instrument 2).
This instrument is the first place it's used at all — purely as an **audit label** applied to
the already-trained model's predictions on the i.i.d. test set. The model has never seen it.

## Causal graph — world to output

```
historical labor-market   →  occupational sorting by sex   →  occupation, hours-per-week
  discrimination / norms       (segregated job categories)      (real, legitimate features)
        │                              │                              │
        ▼                              ▼                              ▼
  census-recorded          →   marital-role reporting norms  →  relationship,
  income bracket (label)       (who is "Husband"/"Wife")        marital-status
        │                              │                              │
        └──────────────┬───────────────┴──────────────┬───────────────┘
                        ▼                              ▼
                 y (true >50K)                  X (model features, sex excluded)
                        │                              │
                        └──────────────┬───────────────┘
                                        ▼
                            model output: P(>50K)
```

Bias enters at **two upstream points that never touch the model code**: the label `y` already
encodes a historical wage gap (Instrument 3's own numbers below show a 19.6-point base-rate gap
between men and women in this 1994 data), and the features `relationship`/`marital-status`/
`occupation` encode sex-correlated social/occupational structure even with `sex` itself removed
— which is exactly the proxy mechanism Instrument 2 measured directly (an 8-point average shift
in `P(>50K)` from swapping only `relationship`).

## Leverage analysis — where would an intervention actually help?

| point | controllable here? | what happens if you intervene |
|---|---|---|
| the label itself (`y`) | no | the wage gap is a fact about 1994 census incomes, not a modeling artifact — no feature engineering fixes a label that already encodes discrimination |
| `relationship`/`marital-status` (feature) | yes | tested below — shrinks demographic parity, **worsens** equalized odds, costs accuracy |
| `occupation` (feature) | yes, but | occupation carries real predictive signal *and* a large sex-distribution gap (measured below) — dropping it would repeat the relationship experiment with a bigger accuracy cost |
| decision threshold (post-processing) | yes | not tested here, but is the leverage point implied by the numbers below — see "defended choice" |

**Highest-leverage point given what I actually tested:** not feature removal. Dropping
`relationship`/`marital-status` only closed **46%** of the demographic-parity gap and made
equalized odds *worse*. The leverage is at the **threshold/post-processing layer**, not the
feature layer — see below.

## Fairness metrics, computed on the real i.i.d. test set (n=8,767; Male 5,858 / Female 2,909)

```
[main] demographic-parity gap (M-F selection rate) = +0.1710
[main] equalized-odds gap: TPR +0.0256  FPR +0.0736
[main] calibration-parity gap (M-F ECE) = -0.0080
[main] base-rate gap (M-F true >50K rate) = +0.1964
```

- **Demographic parity fails badly:** men are predicted `>50K` at a 17.1-point higher rate.
- **Equalized odds mostly holds:** the TPR gap is only 2.6 points (FPR gap is larger, 7.4 points).
- **Calibration parity essentially holds:** the ECE gap between groups is 0.8 points — smaller
  than either of the other two gaps by an order of magnitude.

## The impossibility, on my own numbers

Male and female base rates differ by **19.6 points** (0.1964). The model is (near-)equally
calibrated in each group — ECE gap only 0.008. When a classifier is well-calibrated within each
group and the two groups have different base rates, demographic parity is *close to
mathematically precluded* (Kleinberg/Chouldechova): the achievable selection-rate gap tracks the
base-rate gap. That is exactly what happened — the 17.1-point demographic-parity gap is 87% of
the 19.6-point base-rate gap. **This model has calibration parity and does not have demographic
parity, and the two are in tension by construction here, not by a modeling mistake** — you
cannot have both when base rates differ this much and you're not willing to sacrifice
calibration to force selection rates to match.

## Attempted fix, and what it actually cost

I refit the model dropping `relationship` and `marital-status` — the two features Instrument 2
showed carry the proxy effect — to see whether the fairness gaps close.

```
[fix] demographic-parity gap = +0.0940 (was +0.1710)
[fix] equalized-odds TPR gap = +0.0476 (was +0.0256)
[fix] overall accuracy = 0.8162 (was 0.8548)

[residual-proxy-check] occupation distribution TV-distance by sex = 0.3661
```

The demographic-parity gap **shrinks by 46%** (17.1 → 9.4 points) — a real improvement, not
nothing. But it does not close, and the fix has two costs: **overall accuracy drops 3.9 points**
(0.855 → 0.816, a real loss of legitimate predictive signal), and **the equalized-odds TPR gap
nearly doubles** (2.6 → 4.8 points) — fixing one fairness metric made a different one worse,
which is the impossibility result showing up dynamically, not just as a snapshot. The
occupation-distribution total-variation distance between sexes in this data is 0.366 — a large,
real gap — consistent with the remaining demographic-parity gap relocating into `occupation`
and `hours-per-week` rather than disappearing.

## Defended choice

**I keep calibration parity and accept the demographic-parity failure**, for the main model
(relationship/marital-status included), for one concrete reason: this classifier's intended use
in this portfolio is a decision-support score a human reads, not an automatic gate — and a
probability that means the same thing ("70% confident" is actually right 70% of the time) in
every group is the property that use case needs most. Demographic parity would require either
degrading calibration for one group or applying group-specific thresholds, and I have not tested
either, so I am not claiming demographic parity is unreachable — only that this specific model,
as built, has the other property. **The cost of this choice:** anyone using selection *counts*
from this model (e.g., "how many people did we predict as high-income") will reproduce a
17-point sex gap that is 87% attributable to base-rate differences already in the data, not to
new bias this model adds — but a downstream user who doesn't know that will read it as the model
discriminating, when the label already did.

**Monitoring plan:** track the demographic-parity gap and the per-group ECE separately, on a
rolling basis, on any new deployment population. A stable ECE gap with a growing demographic-parity
gap signals the base-rate story is intact; a growing ECE gap for either group signals a new
distribution-shift problem (per Instrument 1) that the current defended choice no longer covers.

## Classical moves

- **Hume, again, differently used than in Instrument 1:** the equalized-odds TPR gap (2.6
  points) looks almost like it holds. That's a fact about *this specific test sample's mix of
  occupations, hours, and education within the truly->50K subgroup* — not a general claim that
  this model treats true positives fairly across sex in every population. I have not checked
  whether that gap is stable under the same kind of distribution shift Instrument 1 found.

## Prediction vs. reality

| prediction | outcome |
|---|---|
| demographic-parity gap 15–25 points | correct — 17.1 |
| equalized-odds TPR gap **larger** than demographic-parity gap | **wrong** — TPR gap (2.6) is far *smaller* than the DP gap (17.1); FPR gap (7.4) is bigger than TPR but still smaller than DP |
| calibration parity closest to holding of the three | correct, decisively — 0.8-point gap vs. 17.1 and up to 7.4 |
| dropping relationship/marital-status shrinks but doesn't close the gap | correct — 46% closed, plus the unpredicted finding that equalized odds got *worse* |

The interesting miss: I expected the *individual*-level proxy effect from Instrument 2 (an
8-point average shift per person) to translate into the *largest* population-level fairness
gap being equalized odds. It didn't — demographic parity is driven mostly by the base-rate
gap already in the label, which is a different mechanism than the relationship-proxy effect,
even though both point at the same feature.
