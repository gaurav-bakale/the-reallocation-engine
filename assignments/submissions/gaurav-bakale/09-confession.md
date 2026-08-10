# The Confession — where I let the mistake in

**What the mistake was.** I excluded `sex` from the feature set and, for about the first hour
of building this, treated that as having solved the fairness problem — "the model can't
discriminate on sex, I didn't give it sex." I kept `relationship` (Husband/Wife/etc.) and
`marital-status` in the feature set without seriously interrogating them, because they are
obviously useful predictors of income in this dataset and dropping useful predictors felt like
it would just make the model worse for no reason.

**Why I wanted to believe the version that contained it.** Excluding `sex` is a real, standard,
often-recommended step, and taking it made me feel like I'd already done the responsible thing.
That's exactly the fluency trap: the sentence "I removed the protected attribute" *sounds*
complete on its own, and it let me stop asking the next question — "removed from where, and
does anything else in the feature set still carry the same information?" I wanted the model to
be simply-fair-by-construction because that's a cleaner story than the real one, and because I
had already written the code and it ran and produced a sensible-looking accuracy number
(85.5%), which is its own kind of fluency: it *worked*, so it felt *right*.

**How it was caught.** Not by inspection — by the proxy-feature probe I built for Instrument 2,
specifically because the build note pre-registered this exact decision as the one I was least
sure about. Holding every other real attribute of a person bit-for-bit fixed and flipping only
the coded `relationship` role (Husband ↔ Wife) shifted the model's predicted `P(>50K)` by an
average of 8 percentage points, symmetric in both directions, on 3,983 real test rows. `sex`
was never in the model. The shift is not sampling noise — it moved the same direction on
thousands of rows and moved back symmetrically on the swap-back. The instrument didn't just
find a bug; it found that my one clean sentence ("I removed sex") was doing less work than I
was crediting it for.

**What I changed — and what I actually tried.** First, the claim: from "sex is excluded, so
this doesn't discriminate on sex" to "sex is excluded, but `relationship`/`marital-status`
reconstruct an 8-point sex-correlated effect." Then I went further and tested the obvious fix
rather than just declining it: I refit the model **dropping `relationship` and
`marital-status` too** (Instrument 3 / bias-fairness audit). Real result, not a guess: the
population-level demographic-parity gap between sexes shrank from 17.1 points to 9.4 points
(46% closed) — a genuine improvement — but it cost 3.9 points of overall accuracy (0.855 →
0.816) and made a *different* fairness metric, the equalized-odds TPR gap, nearly **double**
(2.6 → 4.8 points). And the occupation-distribution gap between sexes in the remaining features
(total-variation distance 0.366) shows exactly where the rest of the effect likely relocated:
`occupation` and `hours-per-week` are still standing in for some of what `relationship` used to
carry. So "the fix" is real, measured, and partial — not a story I'm telling myself instead of
testing.

**Residual risk.** Even after the fix, 54% of the demographic-parity gap remains, one fairness
metric got worse while another improved, and I did not test whether dropping `occupation` too
(the next candidate proxy) would repeat the same pattern at a larger accuracy cost — or whether
it would ever fully close, since the label itself already encodes a 19.6-point true base-rate
gap between sexes that no feature removal can touch. Anyone deploying a model like this on the
strength of "we don't use the protected attribute" is making exactly the claim I made for the
first hour of this build — and even the improved version still carries most of the original gap.
