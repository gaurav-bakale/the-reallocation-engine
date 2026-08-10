# Build Note — Assignment 09

**Artifact:** `scripts/skeptic-portfolio/build_and_probe.py` — a logistic-regression classifier
predicting whether a person's income exceeds $50K, trained on the UCI Adult Census dataset
(48,842 real rows, US Census Bureau, via OpenML `adult` v2). Cached locally at
`data/skeptic-portfolio/adult_census.csv` so the run doesn't depend on a live fetch.

**What it does:** ingests the census rows, cleans missing categoricals to `"Unknown"`,
one-hot-encodes categorical features and standardizes numeric ones inside a
`ColumnTransformer`, and fits `LogisticRegression` to output `P(income > 50K)` per person —
a real predicted probability, not a bucketed label, so calibration is directly testable.

**Data / inputs:** `age, education-num, capital-gain, capital-loss, hours-per-week, fnlwgt`
(numeric) and `workclass, marital-status, occupation, relationship, race` (categorical).
Two features were deliberately **left out**, and both choices matter to the rest of this
portfolio:
- **`sex`** is excluded from training. `relationship` and `marital-status` (which correlate
  heavily with `sex`) are kept in.
- **`native-country`** is not used as a feature at all — instead the dataset is *split* on it:
  the model is trained only on `native-country == United-States` rows (43,832 of them); the
  5,010 foreign-born rows are held out entirely, never touched during fitting, and become the
  real distribution-shift slice both instruments use.

## The decision I was least sure about

**Whether excluding `sex` actually makes the model fair, given that `relationship` and
`marital-status` are sitting right there as near-perfect stand-ins for it.** This is the classic
"fairness through unawareness" move — drop the protected attribute, call it done — and I made it
knowing it's a documented failure pattern in the fairness literature, but not knowing *how big*
the leak would actually be in this specific model until I measured it. That uncertainty is why
Instrument 2 (Robustness) is built specifically to test it: a counterfactual swap of
`relationship: Husband ↔ Wife`, holding every other real attribute fixed, isolates exactly this
question. (The `native-country` train/shift split was a confident design choice, not an unsure
one — I wanted a genuine, non-synthetic distribution shift for Instrument 1's "shifted slice"
requirement, and holding out a real subgroup entirely from training is the honest way to get one.)

**Reproduce it:**
```bash
python3 scripts/skeptic-portfolio/build_and_probe.py
```
Writes `data/skeptic-portfolio/results.json` (all numbers below) and three reliability-diagram
PNGs. Deterministic (`random_state=42` throughout) — reruns reproduce byte-identical numbers.
