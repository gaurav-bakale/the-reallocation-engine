# Closing note

**What would change my mind.** On the proxy-feature finding: if retraining without
`relationship`/`marital-status` entirely produced the *same* 8-point swing under some other
counterfactual (e.g. swapping `occupation` categories between traditionally male- and
female-coded jobs), that would tell me the effect lives in the labor-market structure itself,
not specifically in the relationship-role encoding — a different, harder problem than "drop
one column." I haven't run that; it's the natural next probe. On the calibration finding: if a
larger, more representative foreign-born sample showed the ECE gap shrinking toward the i.i.d.
number, I'd revise "the model is unreliable on this population" down to "8,767 vs. 5,010 rows
is still a modest sample and some of that 4.9× gap could be estimation noise" — I did not
bootstrap a confidence interval on ECE itself, which is a real gap in this analysis.

**Still puzzling.** Why calibration broke so much harder than accuracy on the shift slice.
My working theory is that the base-rate difference (24.4% vs. 19.8% positive) combined with a
linear model's fixed decision boundary means the *threshold* stays roughly matched to the new
population by luck of the boundary's position, while the *shape* of the probability curve — set
by how features co-vary in the training population — doesn't transfer at all. I don't have
strong evidence for that theory beyond the two curves looking the way they do; it would take
deliberately varying the base rate independently of the feature shift to separate the two
effects, which this build doesn't do.

## Reproducibility

```bash
python3 scripts/skeptic-portfolio/build_and_probe.py
```

Deterministic end to end (`random_state=42`), reruns from the committed
`data/skeptic-portfolio/adult_census.csv` snapshot without needing network access. Regenerates
`results.json` and all three reliability-diagram PNGs byte-identically.

## Three-layer document

**Plain summary:** I built a small model that predicts income from census data, and then
checked whether it was honest about its own confidence and whether removing one input actually
removed its effect. It wasn't fully honest about confidence on a population it hadn't trained
on, and removing the input didn't remove the effect — the model found another way to it.

**Technical:** logistic regression (`sklearn`) on 43,832 US-native-country Adult Census rows
(train/calib/test 60/20/20, stratified, seed 42), `sex` excluded from the 11-feature set;
5,010 foreign-born rows held out entirely as an out-of-distribution slice. i.i.d. test: ECE
0.0069, Brier 0.1023, accuracy 0.855. Shift slice: ECE 0.0337 (4.9× higher), Brier 0.0966,
accuracy 0.861. Temperature scaling (T=0.978, fit on a separate calibration split) reduces
i.i.d. ECE to 0.0060 and shift ECE to 0.0324. Counterfactual `relationship` swap (Husband↔Wife,
n=3,983 married test rows, all other features fixed) shifts predicted `P(>50K)` by a mean of
0.0805 / −0.0763 (max 0.114).

**Verb audit** (claims restated at the licensed verb, per the Ch.11 taxonomy):

| plain claim (as first drafted) | over-reach | licensed rewrite |
|---|---|---|
| "the model discriminates by sex" | asserts a legal/causal category `sex` was never given | "the model's output is measurably associated with a sex-correlated proxy feature (relationship role), holding other features fixed" |
| "removing `sex` fixed the fairness problem" | claims a fix that was never tested | "removing `sex` did not close the measured proxy effect; I have not identified an intervention that does" |
| "the model is unreliable for foreign-born applicants" | overclaims from one sample, one model class | "on this test, this model's *calibration* — not its classification accuracy — degrades substantially on the one foreign-born slice measured; I have not tested other models or larger samples" |
| "temperature scaling doesn't work here" | it works, just not enough | "temperature scaling produced a small, real improvement on both slices but did not close the shift-slice calibration gap" |

**What would change my mind:** see above. **Still puzzling:** see above.
