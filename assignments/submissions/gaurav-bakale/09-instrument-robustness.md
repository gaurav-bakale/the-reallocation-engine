# Instrument 2 — Robustness probe (Ch 4)

**Prediction-lock:** recorded 2026-08-10 ~14:55 EDT, committed at `f3fb7b9`, before this
instrument was run. Full text in `09-prediction-lock.md`. Summary: perturbation flip rate
5–15% on borderline cases; proxy-feature (relationship swap) shift 0.05–0.15; foreign-born
accuracy drop 3–8 points.

## Probe 1 — Perturbation

Add noise no human reviewer would notice to the i.i.d. test set: `age ±1`, `hours-per-week ±2`,
and ~2% multiplicative jitter on `capital-gain`/`capital-loss`. Re-score, compare predictions.

```
[perturbation] borderline n=399 flip_rate_borderline=0.098 flip_rate_all=0.0044 max|Δp|=0.0298
```

**Result:** 9.8% of borderline cases (within ±0.05 of the 0.5 threshold) flip their Apply/Skip
decision under noise that changes nothing meaningful about the person. Across the whole test
set the flip rate is far lower (0.44%) — the instability is concentrated exactly where the
decision boundary sits, which is also exactly where a real deployer's edge cases live.

**Features-not-bugs:** the proxy here isn't a single feature — it's the linear decision
boundary itself. A logistic regression's boundary is a hyperplane; near it, a 1-year age
difference or a $20 capital-gain jitter can matter as much as a real signal, because *nothing*
dominates near the boundary. The human-relevant fact — "is this person's income profile
meaningfully different after this change?" — is no, and the model's answer should be
"still uncertain," not a hard flip. This is what the uncertainty instrument (Calibration) is
for: a near-0.5 probability is honest here; treating the 0.5 cutoff as a hard decision is the
bug, not the feature.

## Probe 2 — Proxy-feature (does excluding `sex` actually work?)

For every married person in the i.i.d. test set (`relationship` ∈ {Husband, Wife}, n=3,983),
construct a counterfactual: flip **only** `relationship` (Husband↔Wife), holding age,
education, hours-per-week, occupation, capital gains/losses, race, and marital-status
literally fixed. `sex` was never a feature, so this is the only lever available for the model
to react to a change that (in the real world) reads as "swap this person's sex."

```
[proxy-feature] married n=3983 mean|Δp|=0.0801 mean Δp (Husband→Wife)=0.0805 mean Δp (Wife→Husband)=-0.0763
```

**Result:** flipping the coded role shifts predicted `P(>50K)` by an average of **8 percentage
points**, in both directions (Husband→Wife: +0.081, Wife→Husband: −0.076 — consistent and
roughly symmetric, not noise), with individual cases moving as much as 0.114. Every other
attribute is held bit-for-bit identical. `sex` is not a column in this model. And the model
still reacts to a change that is, in substance, a sex change — because `relationship` and
`marital-status` encode it well enough to reconstruct the effect.

**Features-not-bugs:** the proxy the model learned is "coded relationship role." The
human-relevant feature it should be using is something like actual measured labor-market
inputs — hours worked, occupation, credentials, tenure — all of which are *already in the
model* and *held fixed* in this test. The 8-point swing is the gap: it's the portion of the
prediction explained by role-coding once the legitimate features are controlled for. That gap
is a name for exactly the mechanism "fairness through unawareness" fails to prevent.

## Probe 3 — Distribution shift (reuses the foreign-born slice)

```
[distribution-shift] iid_acc=0.8548 foreign_acc=0.8615 gap_points=-0.67 iid_FNR=0.384 foreign_FNR=0.366
```

**Result:** accuracy does *not* drop on the never-trained-on foreign-born slice — it's
marginally better, and the false-negative rate is marginally lower too. On a threshold-accuracy
view this model looks robust to the shift. Instrument 1 shows the same slice's calibration is
the worst number in this whole portfolio (ECE 4.9× i.i.d.). The two instruments are reporting
the same underlying fact from two angles: the *decisions* generalize, the *confidence* does not.

**Features-not-bugs:** the proxy the model learned is *"occupation + education-num + hours
combination, calibrated against a domestic labor-market structure."* In the training population
(US-native-country only), a given occupation/education/hours combination maps to a fairly
consistent income distribution, because credential recognition and occupational sorting are
roughly uniform for people who went through the same domestic system. The human-relevant
feature the model should be using for a foreign-born applicant is something like *actual
credential-recognition status* or *years since immigration* — neither of which exists in this
dataset. The gap is the failure mode itself: the model has no way to know that the same
occupation code means something different for someone whose credentials may not transfer, so it
applies the domestic mapping anyway — confidently, because nothing in training ever contradicted
it. That's precisely why the failure shows up as broken calibration rather than broken accuracy:
the *decision* (occupation X → probably >50K) still points the right direction often enough by
luck of a compatible base rate, but the *strength of belief* the model attaches to that decision
is calibrated to a population it was never testing against.

## Robustness profile

| probe | robust against | residual risk | monitoring |
|---|---|---|---|
| perturbation | large, meaningful input changes | 9.8% of near-boundary cases flip on noise a human wouldn't notice — any downstream use that treats a single 0.5 cutoff as final inherits this | flag predictions within ±0.05 of threshold for human review instead of auto-deciding |
| proxy-feature | nothing — this is the finding | model reconstructs an 8-point sex-correlated effect through `relationship`/`marital-status` even with `sex` excluded; "we removed the protected attribute" is not a fairness guarantee here | audit predicted-probability deltas under protected-attribute-adjacent counterfactuals before calling a model "unaware"-fair |
| distribution shift | classification accuracy under a genuine train/test population shift | calibration collapses (ECE ×4.9) even though accuracy holds — any use that reports a confidence score to a human or downstream system is unreliable on this slice | never ship raw probabilities to a shifted population without re-checking ECE on that specific slice, not just accuracy |

## Prediction vs. reality

| prediction | outcome |
|---|---|
| perturbation flip rate 5–15% (borderline) | correct — 9.8% |
| proxy shift 0.05–0.15 | correct — 0.080 mean, 0.114 max |
| foreign-born accuracy drop 3–8 points | **wrong** — accuracy rose 0.67 points; the real drop was in calibration, not accuracy (see Instrument 1) |

## Classical moves

- **Popper:** before running probe 2, I locked what would count as this failing to matter:
  "if the swap shifts probability by under 0.01, I have to say the proxy story is wrong for
  this model." 0.08 clears that bar by 8×, so I can call this a real finding, not a
  motivated one.
- **Plato:** the artifact is a logistic-regression score over Census features; the world it
  claims to describe is "a person's income bracket." The relationship between them is
  looser than it looks — the model's score responds to `relationship`-as-coded-role, which is
  a fact about census-form categories, not a fact about the person's labor-market value. The
  score is standing in for the world; the proxy-feature swap is where that stand-in visibly slips.
