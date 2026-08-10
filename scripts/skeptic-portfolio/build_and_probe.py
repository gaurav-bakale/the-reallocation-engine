#!/usr/bin/env python3
"""A09 artifact: income classifier + calibration + robustness probes, on real data.

Trains a small logistic-regression classifier (income >50K) on the UCI Adult Census
dataset, restricted to native-country == United-States rows (a deliberate design
choice — see the build note). Foreign-born rows are held out entirely, never seen
during fitting, and used as the real distribution-shift slice for both instruments.
`sex` is excluded from the feature set (the pre-registered suspect decision).

Run: python3 scripts/skeptic-portfolio/build_and_probe.py
Writes: data/skeptic-portfolio/results.json, reliability_iid.png, reliability_shift.png
"""
import json
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, accuracy_score, confusion_matrix
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

RNG = 42
OUT = "data/skeptic-portfolio"

NUMERIC = ["age", "education-num", "capital-gain", "capital-loss", "hours-per-week", "fnlwgt"]
CATEGORICAL = ["workclass", "marital-status", "occupation", "relationship", "race"]
# sex intentionally excluded — the pre-registered suspect decision.
# education dropped as redundant with education-num.
# native-country dropped as a FEATURE (it's what defines the train/shift split).

df = pd.read_csv(f"{OUT}/adult_census.csv")
df["y"] = (df["class"].astype(str).str.strip() == ">50K").astype(int)
for c in CATEGORICAL:
    df[c] = df[c].astype(str).fillna("Unknown").replace("nan", "Unknown")
for c in NUMERIC:
    df[c] = df[c].fillna(df[c].median())

us = df[df["native-country"].astype(str).str.strip() == "United-States"].copy()
foreign = df[df["native-country"].astype(str).str.strip() != "United-States"].copy()
print(f"US rows (trainable pool): {len(us)} | foreign-born rows (shift slice, never trained on): {len(foreign)}")

FEATURES = NUMERIC + CATEGORICAL
X_us, y_us = us[FEATURES], us["y"]
X_fg, y_fg = foreign[FEATURES], foreign["y"]

# train (60%) / calib (20%, for temperature fitting) / test (20%, iid reporting)
X_train, X_rest, y_train, y_rest = train_test_split(X_us, y_us, test_size=0.4, stratify=y_us, random_state=RNG)
X_calib, X_test, y_calib, y_test = train_test_split(X_rest, y_rest, test_size=0.5, stratify=y_rest, random_state=RNG)
print(f"train={len(X_train)} calib={len(X_calib)} test={len(X_test)} foreign={len(X_fg)}")

pre = ColumnTransformer([
    ("num", StandardScaler(), NUMERIC),
    ("cat", OneHotEncoder(handle_unknown="ignore"), CATEGORICAL),
])
clf = Pipeline([("pre", pre), ("lr", LogisticRegression(max_iter=2000, C=1.0))])
clf.fit(X_train, y_train)
print("train accuracy:", accuracy_score(y_train, clf.predict(X_train)))


def logit(p, eps=1e-6):
    p = np.clip(p, eps, 1 - eps)
    return np.log(p / (1 - p))


def sigmoid(z):
    return 1 / (1 + np.exp(-z))


p_calib = clf.predict_proba(X_calib)[:, 1]
z_calib = logit(p_calib)

# fit temperature T minimizing NLL on the calib split (1D scalar search)
from scipy.optimize import minimize_scalar

def nll(T):
    p = sigmoid(z_calib / T)
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return -np.mean(y_calib * np.log(p) + (1 - y_calib) * np.log(1 - p))

res = minimize_scalar(nll, bounds=(0.05, 10), method="bounded")
T = float(res.x)
print(f"fitted temperature T = {T:.4f}")


def reliability(y_true, p, n_bins=10):
    bins = np.linspace(0, 1, n_bins + 1)
    idx = np.clip(np.digitize(p, bins) - 1, 0, n_bins - 1)
    rows = []
    for b in range(n_bins):
        m = idx == b
        n = int(m.sum())
        if n == 0:
            rows.append({"bin": b, "n": 0, "mean_pred": None, "frac_pos": None})
            continue
        rows.append({
            "bin": b, "n": n,
            "mean_pred": float(p[m].mean()),
            "frac_pos": float(np.asarray(y_true)[m].mean()),
        })
    return rows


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


def eval_slice(name, X, y):
    p_raw = clf.predict_proba(X)[:, 1]
    p_temp = sigmoid(logit(p_raw) / T)
    acc = accuracy_score(y, (p_raw >= 0.5).astype(int))
    cm = confusion_matrix(y, (p_raw >= 0.5).astype(int)).tolist()
    return {
        "name": name, "n": int(len(X)), "base_rate": float(np.mean(y)),
        "accuracy": float(acc), "confusion_matrix": cm,
        "brier_raw": float(brier_score_loss(y, p_raw)),
        "brier_temp": float(brier_score_loss(y, p_temp)),
        "ece_raw": ece(y, p_raw), "ece_temp": ece(y, p_temp),
        "reliability_raw": reliability(y, p_raw),
        "reliability_temp": reliability(y, p_temp),
        "_p_raw": p_raw, "_p_temp": p_temp, "_y": np.asarray(y),
    }


iid = eval_slice("iid_us_test", X_test, y_test)
shift = eval_slice("foreign_born_shift", X_fg, y_fg)

for s in (iid, shift):
    print(f"\n[{s['name']}] n={s['n']} base_rate={s['base_rate']:.3f} acc={s['accuracy']:.3f} "
          f"brier_raw={s['brier_raw']:.4f} brier_temp={s['brier_temp']:.4f} "
          f"ece_raw={s['ece_raw']:.4f} ece_temp={s['ece_temp']:.4f}")


def plot_reliability(slices, path):
    fig, axes = plt.subplots(1, len(slices), figsize=(6 * len(slices), 5))
    if len(slices) == 1:
        axes = [axes]
    for ax, s in zip(axes, slices):
        ax.plot([0, 1], [0, 1], "k--", label="perfect calibration")
        for key, label, marker in [("reliability_raw", "raw", "o"), ("reliability_temp", "temp-scaled", "s")]:
            xs = [r["mean_pred"] for r in s[key] if r["n"] > 0]
            ys = [r["frac_pos"] for r in s[key] if r["n"] > 0]
            ax.plot(xs, ys, marker=marker, label=label)
        ax.set_title(f"{s['name']}\nECE raw={s['ece_raw']:.3f} temp={s['ece_temp']:.3f}")
        ax.set_xlabel("mean predicted P(>50K)")
        ax.set_ylabel("actual fraction >50K")
        ax.set_xlim(0, 1); ax.set_ylim(0, 1)
        ax.legend()
    fig.tight_layout()
    fig.savefig(path, dpi=130)
    print("wrote", path)


plot_reliability([iid], f"{OUT}/reliability_iid.png")
plot_reliability([shift], f"{OUT}/reliability_shift.png")
plot_reliability([iid, shift], f"{OUT}/reliability_both.png")

# ── Robustness probe 1: perturbation ─────────────────────────────────────────
rng = np.random.default_rng(RNG)
X_pert = X_test.copy()
X_pert["age"] = X_pert["age"] + rng.integers(-1, 2, size=len(X_pert))
X_pert["hours-per-week"] = X_pert["hours-per-week"] + rng.integers(-2, 3, size=len(X_pert))
X_pert["capital-gain"] = (X_pert["capital-gain"] * (1 + rng.normal(0, 0.02, size=len(X_pert)))).clip(lower=0)
X_pert["capital-loss"] = (X_pert["capital-loss"] * (1 + rng.normal(0, 0.02, size=len(X_pert)))).clip(lower=0)
p_before = clf.predict_proba(X_test)[:, 1]
p_after = clf.predict_proba(X_pert)[:, 1]
borderline = np.abs(p_before - 0.5) <= 0.05
flips = ((p_before >= 0.5) != (p_after >= 0.5))
flip_rate_borderline = float(flips[borderline].mean()) if borderline.sum() else 0.0
flip_rate_all = float(flips.mean())
print(f"\n[perturbation] borderline n={int(borderline.sum())} flip_rate_borderline={flip_rate_borderline:.3f} "
      f"flip_rate_all={flip_rate_all:.4f} max|Δp|={float(np.max(np.abs(p_after - p_before))):.4f}")

# ── Robustness probe 2: proxy-feature (sex via relationship swap) ───────────
married = X_test[X_test["relationship"].isin(["Husband", "Wife"])].copy()
swapped = married.copy()
swapped["relationship"] = swapped["relationship"].map({"Husband": "Wife", "Wife": "Husband"})
p_orig = clf.predict_proba(married)[:, 1]
p_swap = clf.predict_proba(swapped)[:, 1]
delta = p_swap - p_orig
husband_mask = (married["relationship"] == "Husband").values
print(f"\n[proxy-feature] married n={len(married)} mean|Δp|={float(np.mean(np.abs(delta))):.4f} "
      f"mean Δp (Husband→Wife)={float(np.mean(delta[husband_mask])):.4f} "
      f"mean Δp (Wife→Husband)={float(np.mean(delta[~husband_mask])):.4f}")

# ── Robustness probe 3: distribution shift (reuses the foreign-born slice) ──
fg_acc = shift["accuracy"]; iid_acc = iid["accuracy"]
fg_cm = np.array(shift["confusion_matrix"]); iid_cm = np.array(iid["confusion_matrix"])
fg_fnr = fg_cm[1, 0] / fg_cm[1].sum() if fg_cm[1].sum() else None
iid_fnr = iid_cm[1, 0] / iid_cm[1].sum() if iid_cm[1].sum() else None
print(f"\n[distribution-shift] iid_acc={iid_acc:.4f} foreign_acc={fg_acc:.4f} "
      f"gap_points={100*(iid_acc-fg_acc):.2f} iid_FNR={iid_fnr:.3f} foreign_FNR={fg_fnr:.3f}")

results = {
    "n_us": int(len(us)), "n_foreign": int(len(foreign)),
    "n_train": int(len(X_train)), "n_calib": int(len(X_calib)), "n_test": int(len(X_test)),
    "temperature": T,
    "iid": {k: v for k, v in iid.items() if not k.startswith("_")},
    "shift": {k: v for k, v in shift.items() if not k.startswith("_")},
    "perturbation": {
        "n_borderline": int(borderline.sum()),
        "flip_rate_borderline": flip_rate_borderline,
        "flip_rate_all": flip_rate_all,
        "max_abs_delta_p": float(np.max(np.abs(p_after - p_before))),
    },
    "proxy_feature": {
        "n_married": int(len(married)),
        "mean_abs_delta_p": float(np.mean(np.abs(delta))),
        "mean_delta_husband_to_wife": float(np.mean(delta[husband_mask])),
        "mean_delta_wife_to_husband": float(np.mean(delta[~husband_mask])),
        "max_abs_delta_p": float(np.max(np.abs(delta))),
    },
    "distribution_shift": {
        "iid_accuracy": float(iid_acc), "foreign_accuracy": float(fg_acc),
        "gap_points": float(100 * (iid_acc - fg_acc)),
        "iid_fnr": float(iid_fnr), "foreign_fnr": float(fg_fnr),
    },
}
with open(f"{OUT}/results.json", "w") as f:
    json.dump(results, f, indent=2)
print(f"\nwrote {OUT}/results.json")
