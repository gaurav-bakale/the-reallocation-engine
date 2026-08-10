# Instrument 1 — Calibration (Ch 2 + Ch 11)

**Prediction-lock:** recorded 2026-08-10 ~14:55 EDT, committed at `f3fb7b9`, before this
instrument was run. Full text in `09-prediction-lock.md`. Summary of what I predicted:
i.i.d. Brier in [0.12, 0.15]; shift-slice ECE at least 1.5× the i.i.d. ECE; temperature scaling
helps i.i.d. modestly but doesn't close the shift-slice gap.

## Method

`build_and_probe.py` splits the US-only pool into train (60%, 26,299 rows) / calibration
(20%, 8,766 rows, used only to fit temperature) / test (20%, 8,767 rows, held out for
reporting). The classifier never sees the foreign-born rows (5,010) at any stage. For each
slice I bin predicted `P(>50K)` into 10 equal-width bins, compute the reliability diagram
(mean predicted vs. actual fraction positive per bin), Brier score, and Expected Calibration
Error (ECE = Σ (nᵦ/n)·|accᵦ − confᵦ|). Temperature `T` is fit by minimizing NLL on the
calibration split only (never on the slice being reported), then applied to both test slices
via `sigmoid(logit(p)/T)`.

## Result — verbatim run output

```
[iid_us_test] n=8767 base_rate=0.244 acc=0.855 brier_raw=0.1023 brier_temp=0.1023 ece_raw=0.0069 ece_temp=0.0060
[foreign_born_shift] n=5010 base_rate=0.198 acc=0.861 brier_raw=0.0966 brier_temp=0.0967 ece_raw=0.0337 ece_temp=0.0324
fitted temperature T = 0.9781
```

![reliability diagrams, i.i.d. vs. shift](../../../data/skeptic-portfolio/reliability_both.png)

## What moved, and the decorative number

Brier score actually came in *better* than i.i.d. than I predicted (0.1023 vs. my floor of
0.12) — the model is a genuinely decent probabilistic fit on data shaped like its training
distribution. ECE on the i.i.d. test is tiny (0.0069): the reliability curve tracks the
diagonal almost exactly.

On the foreign-born shift slice, ECE **jumps 4.9×** to 0.0337, and the reliability diagram
shows the real shape of the failure: the curve sags *below* the diagonal for every bin above
~0.35 — the model is **overconfident**, handing out higher probabilities than the true rate
supports, across the whole upper half of its own probability range.

Here is the catch the assignment is fishing for. **Accuracy on the shift slice is not worse —
it's slightly better** (0.861 vs. 0.855 i.i.d., base rates aside). If you reported accuracy
alone, this model would look like it *generalizes fine* to foreign-born applicants. Accuracy is
the decorative number: it only checks whether the 0.5-threshold decision landed on the right
side, and a model can keep landing on the right side of 0.5 while its actual confidence
machinery is measurably broken underneath. ECE — which measures whether "70% confident" really
means 70%-of-the-time-right — catches exactly what accuracy hides.

Temperature scaling barely moves either number (T = 0.978, essentially 1.0): it shaved
i.i.d. ECE from 0.0069 to 0.0060 and shift ECE from 0.0337 to 0.0324. A single global scalar
cannot fix a *shape* mismatch that is specific to one subgroup — which is exactly what a global
rescale should and shouldn't be expected to do, and matches my prediction on that point.

## Prediction vs. reality

| prediction | outcome |
|---|---|
| i.i.d. Brier in [0.12, 0.15] | **wrong** — 0.1023, better than predicted |
| i.i.d. ECE under 0.03 | correct — 0.0069 |
| shift ECE ≥ 1.5× i.i.d. ECE | correct, and **much larger** than expected (4.9× vs. "at least 1.5×") |
| temperature scaling fails to close most of the shift gap | correct — closes ~4% of the gap |

The genuine surprise: I predicted the shift slice would fail on *accuracy*. It didn't — it
held up (even nudged higher). The failure showed up entirely in calibration, which is the more
dangerous version of this mistake, because a deployer watching only accuracy would never see it.

## Classical moves

- **Hume:** the i.i.d. ECE of 0.0069 is a fact about *this test sample drawn from the same
  distribution as training* — it licenses no claim about how this model calibrates on any
  population it wasn't fit near. The 4.9× gap on the foreign-born slice is the demonstration,
  not a hypothetical: confidence about the sample is not confidence about the world.
- **Descartes:** how could "this model is well-calibrated" be false even though ECE = 0.0069
  looks clean? Because I only checked one slice. A single good number from one test set is
  compatible with the model being badly wrong everywhere the test set didn't sample from —
  exactly what the foreign-born slice showed.
