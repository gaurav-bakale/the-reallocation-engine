#!/usr/bin/env python3
"""A09 stretch instrument: Bias & Fairness (Ch 6+7) on the same build.

Reuses the identical data prep / split as build_and_probe.py (same random_state,
same feature set: sex excluded from training throughout). The only new thing
this script does is look up the real `sex` label for each test row -- purely
as an AUDIT label, never as a model input -- and compute fairness metrics
against it. Also fits an "attempted fix" variant (drops relationship +
marital-status too) to see whether the proxy effect closes or relocates.

Run: python3 scripts/skeptic-portfolio/bias_audit.py
Writes: data/skeptic-portfolio/bias_audit_results.json
"""
import json
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

RNG = 42
OUT = "data/skeptic-portfolio"

NUMERIC = ["age", "education-num", "capital-gain", "capital-loss", "hours-per-week", "fnlwgt"]
CATEGORICAL = ["workclass", "marital-status", "occupation", "relationship", "race"]

df = pd.read_csv(f"{OUT}/adult_census.csv")
df["y"] = (df["class"].astype(str).str.strip() == ">50K").astype(int)
for c in CATEGORICAL:
    df[c] = df[c].astype(str).fillna("Unknown").replace("nan", "Unknown")
for c in NUMERIC:
    df[c] = df[c].fillna(df[c].median())
df["sex"] = df["sex"].astype(str).str.strip()

us = df[df["native-country"].astype(str).str.strip() == "United-States"].copy()
FEATURES = NUMERIC + CATEGORICAL
X_us, y_us = us[FEATURES], us["y"]

X_train, X_rest, y_train, y_rest = train_test_split(X_us, y_us, test_size=0.4, stratify=y_us, random_state=RNG)
X_calib, X_test, y_calib, y_test = train_test_split(X_rest, y_rest, test_size=0.5, stratify=y_rest, random_state=RNG)
sex_test = us.loc[X_test.index, "sex"]
print(f"test n={len(X_test)} | Male={int((sex_test=='Male').sum())} Female={int((sex_test=='Female').sum())}")


def make_pipeline(numeric, categorical):
    pre = ColumnTransformer([
        ("num", StandardScaler(), numeric),
        ("cat", OneHotEncoder(handle_unknown="ignore"), categorical),
    ])
    return Pipeline([("pre", pre), ("lr", LogisticRegression(max_iter=2000, C=1.0))])


def ece(y_true, p, n_bins=10):
    bins = np.linspace(0, 1, n_bins + 1)
    idx = np.clip(np.digitize(p, bins) - 1, 0, n_bins - 1)
    n = len(p)
    e = 0.0
    for b in range(n_bins):
        m = idx == b
        if m.sum() == 0:
            continue
        e += (m.sum() / n) * abs(np.asarray(y_true)[m].mean() - p[m].mean())
    return float(e)


def fairness_report(y_true, y_pred, p, group, label):
    y_true, y_pred, p = np.asarray(y_true), np.asarray(y_pred), np.asarray(p)
    group = np.asarray(group)
    out = {"label": label}
    for g in sorted(set(group)):
        m = group == g
        tp_fn = m & (y_true == 1)
        fp_tn = m & (y_true == 0)
        out[g] = {
            "n": int(m.sum()),
            "base_rate": float(y_true[m].mean()),
            "selection_rate": float(y_pred[m].mean()),          # demographic parity input
            "tpr": float(y_pred[tp_fn].mean()) if tp_fn.sum() else None,   # equalized odds input
            "fpr": float(y_pred[fp_tn].mean()) if fp_tn.sum() else None,
            "ece": ece(y_true[m], p[m]),                         # calibration parity input
            "accuracy": float(accuracy_score(y_true[m], y_pred[m])),
        }
    return out


# ── main model (sex excluded; relationship/marital-status kept — the audited build) ──
clf = make_pipeline(NUMERIC, CATEGORICAL)
clf.fit(X_train, y_train)
p_test = clf.predict_proba(X_test)[:, 1]
y_pred = (p_test >= 0.5).astype(int)
main_report = fairness_report(y_test, y_pred, p_test, sex_test, "main (relationship+marital-status kept)")

male, female = main_report["Male"], main_report["Female"]
dp_gap = male["selection_rate"] - female["selection_rate"]
eo_tpr_gap = male["tpr"] - female["tpr"]
eo_fpr_gap = male["fpr"] - female["fpr"]
cal_gap = male["ece"] - female["ece"]
base_rate_gap = male["base_rate"] - female["base_rate"]
print(f"\n[main] demographic-parity gap (M-F selection rate) = {dp_gap:+.4f}")
print(f"[main] equalized-odds gap: TPR {eo_tpr_gap:+.4f}  FPR {eo_fpr_gap:+.4f}")
print(f"[main] calibration-parity gap (M-F ECE) = {cal_gap:+.4f}")
print(f"[main] base-rate gap (M-F true >50K rate) = {base_rate_gap:+.4f}")

# ── attempted fix: drop relationship + marital-status too ───────────────────
FEATURES_FIX = [f for f in NUMERIC + CATEGORICAL if f not in ("relationship", "marital-status")]
CAT_FIX = [c for c in CATEGORICAL if c not in ("relationship", "marital-status")]
clf_fix = make_pipeline(NUMERIC, CAT_FIX)
clf_fix.fit(X_train[FEATURES_FIX], y_train)
p_fix = clf_fix.predict_proba(X_test[FEATURES_FIX])[:, 1]
y_pred_fix = (p_fix >= 0.5).astype(int)
fix_report = fairness_report(y_test, y_pred_fix, p_fix, sex_test, "fix (relationship+marital-status dropped)")
male_f, female_f = fix_report["Male"], fix_report["Female"]
dp_gap_fix = male_f["selection_rate"] - female_f["selection_rate"]
eo_tpr_gap_fix = male_f["tpr"] - female_f["tpr"]
acc_main = accuracy_score(y_test, y_pred)
acc_fix = accuracy_score(y_test, y_pred_fix)
print(f"\n[fix] demographic-parity gap = {dp_gap_fix:+.4f} (was {dp_gap:+.4f})")
print(f"[fix] equalized-odds TPR gap = {eo_tpr_gap_fix:+.4f} (was {eo_tpr_gap:+.4f})")
print(f"[fix] overall accuracy = {acc_fix:.4f} (was {acc_main:.4f})")

# how much of the remaining gap could occupation/hours be carrying? quick check:
# correlate sex with occupation category (Cramer's V-ish via crosstab max share) as a proxy signal check
occ_by_sex = pd.crosstab(us.loc[X_test.index, "occupation"], sex_test, normalize="columns")
occ_gap = float((occ_by_sex["Male"] - occ_by_sex["Female"]).abs().sum() / 2)  # total variation distance
print(f"\n[residual-proxy-check] occupation distribution TV-distance by sex = {occ_gap:.4f}")

results = {
    "main": main_report,
    "gaps_main": {"demographic_parity": dp_gap, "equalized_odds_tpr": eo_tpr_gap,
                  "equalized_odds_fpr": eo_fpr_gap, "calibration_parity_ece": cal_gap,
                  "base_rate_gap": base_rate_gap},
    "fix": fix_report,
    "gaps_fix": {"demographic_parity": dp_gap_fix, "equalized_odds_tpr": eo_tpr_gap_fix},
    "accuracy": {"main": float(acc_main), "fix": float(acc_fix)},
    "occupation_tv_distance_by_sex": occ_gap,
}
with open(f"{OUT}/bias_audit_results.json", "w") as f:
    json.dump(results, f, indent=2)
print(f"\nwrote {OUT}/bias_audit_results.json")
