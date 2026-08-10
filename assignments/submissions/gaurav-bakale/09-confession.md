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

**What I changed.** I didn't retrain a "fixed" model, because there isn't an obvious fix that
doesn't create a new claim I'd have to test in turn (dropping `relationship`/`marital-status`
too would remove real, legitimate signal and I have no evidence that fixes anything rather than
just hiding the same effect one layer deeper — e.g., `occupation` and `hours-per-week` could
still carry a residual correlation with sex through occupational sorting). What I changed is the
claim I'm willing to make about the model: from "sex is excluded, so this doesn't discriminate
on sex" to "sex is excluded, but `relationship`/`marital-status` reconstruct an 8-point
sex-correlated effect, and I have not measured whether that effect is legitimate (labor-market
signal that happens to correlate with role) or illegitimate (pure role bias) — I don't have the
outcome data to tell those apart, and neither claim is licensed by what I ran."

**Residual risk.** The proxy effect is measured but not explained. I don't know how much of the
8-point swing reflects a real, defensible pattern in 1994 census labor-market structure versus
a spurious artifact of small subgroup sizes in some occupation/relationship combinations. Anyone
deploying a model like this on the strength of "we don't use the protected attribute" is making
exactly the claim I made for the first hour of this build — and this portfolio is the evidence
that claim doesn't hold without a probe like the one that caught it here.
