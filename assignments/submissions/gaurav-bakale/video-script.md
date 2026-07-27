# Explainer Video Script — `freelance-gig-triage` (3–5 min)

*Target: ~4:30. One QuickTime screen recording, mic on. Two windows open before recording:
the mode file (`recipes/freelance-gig-triage.md`) and a terminal at the repo root, font ~18pt.
Nothing else on screen — no `private/`, no `data/ats/`, no notifications.*

*Don't read these lines word-for-word — that's what makes videos sound scripted. Glance at
the bold prompt for each section and say it how you'd explain it to a classmate. The
1:15–2:45 block is the graded **unscripted, uncut live terminal segment** — one take, no cuts.*

---

## 0:00 — Who it's for *(screen: mode file header)*

**Prompt: it's for me, and why.**

Something like:

> "Hey, so this is the mode I built, it's called freelance-gig-triage. Honestly I built it
> for myself. I'm doing my masters right now, I'm on OPT, and I've been trying to pick up
> freelance work on the side — small stuff, landing pages, database schemas, some LLM agent
> work. Problem is I've got maybe ten hours a week for this. If I spend three of those hours
> just writing proposals for gigs that were never gonna work out, that's the whole thing
> gone. So the question this mode answers is basically — which gigs are actually worth a
> proposal this week."

## 0:35 — The asymmetry *(screen: scroll to Decision model)*

**Prompt: the four things you can't see from a listing, and gates vs votes.**

> "The annoying thing about gig boards is that everything that actually matters is hidden.
> Like — can I even finish this with AI help, or is it secretly a three-week project? Is this
> client gonna pay? Is the posting even still open, or does it already have fifty proposals
> on it? And can I hit the deadline with the hours I have? None of that is on the listing.
> So the mode scores each of those separately. And two of them — is it still live, and can I
> make the deadline — those aren't scores, they're gates. If a gate fails, the gig is dead,
> I don't care how good it pays."

## 1:15 — ⏺ LIVE, UNSCRIPTED, UNCUT *(terminal — one take, keep rolling no matter what)*

**Just run it and react to what's on screen. Don't rehearse this part.**

```bash
npm run gig:score -- data/upwork/gigs.remotive.evidence.json
```

Say what you see — roughly: these are 10 real contract postings pulled from Remotive…
there's the summary line, 7 apply, 3 skip.

Then open the report live:

```bash
cat data/upwork/gig-scores.md
```

Scroll, pick a row, and walk through it in your own words: here's the math for this one —
the fit score, the pay score, client trust, times the two gates. Then point at the three
Skips at the bottom: these three got killed by the deadline gate, time_fit is basically
zero. Say you'll come back to those because they turned out to be interesting.

*(If something errors: leave it in. Read the error out loud, fix it, re-run. That's the
proof it's live.)*

## 2:45 — What I learned from running it *(screen: worked-run.md, "Broke during testing")*

**Prompt: I predicted two failure modes on paper, and the run produced both anyway.**

> "So here's the part I didn't expect. When I wrote the justification I called out two ways
> this thing would probably fail. And then I ran it on real data and it did both of them.
> It told me to apply to a Head of Sales job — because the AI-fit score is just keyword
> matching, and something in the description tripped it. And those three skipped gigs from
> before? Those were mistakes too. The deadline parser saw the word 'immediately' in some
> marketing copy and decided the deadline was zero days. Three totally fine gigs, gone.
> The thing I took away from that — knowing about a failure mode ahead of time doesn't stop
> it from happening. What saved me is that every score has the math attached, so I could
> actually go look at *why* it skipped something. Otherwise I'd never have noticed, because
> you don't see the gigs a filter hides from you."

## 3:45 — Honest limitation *(screen: mode file, "What it CANNOT verify")*

**Prompt: on this source, two of the five signals are fake-neutral.**

> "The honest limitation: Remotive doesn't give you any client history, and it doesn't show
> proposal counts. So client trust and liveness just fall back to a neutral default. Which
> means my five-signal score is really two signals wearing a trenchcoat — it's AI-fit plus
> pay. The two things I most need to know — will this client pay, is this gig actually still
> open — it cannot verify from this source at all. That's why I left the status at
> RUNNABLE-SAMPLE and not something fancier. Next step is pointing it at a source that has
> those signals, and swapping the keyword heuristic for an actual LLM read of the description."

## 4:20 — Close *(screen: back to mode file)*

> "So yeah — it's not that the score is right. It's that I can see exactly which parts are
> real data and which parts are guesses, and that's what stops me from wasting a proposal on
> something that just *looked* good. That's it, thanks."

---

## Recording checklist

- [ ] Run the score command once off-camera first so npm is warm (the recorded run is still
      live and uncut — it just shouldn't choke on a cold start).
- [ ] Font ~18pt, table readable at 1080p.
- [ ] Mic check, quiet room, QuickTime / Cmd+Shift+5.
- [ ] Do one timed pass — must land in 3–5 min. If over, trim section 0:35 first.
- [ ] Nothing personal on screen.
- [ ] Export → upload **unlisted** (YouTube unlisted / Drive link-only), or keep the file if
      it fits Canvas's upload limit.
- [ ] Put the file or link in the zip, upload to Canvas by 11:59pm.

## After recording — add the link to the zip

Tell Claude the link, or:

```bash
cd /Users/gauravbakale/Documents/personal/NEU/computationSkepticism/reallocation_engine
printf '# Explainer video\n\nUnlisted link: <PASTE-URL-HERE>\n' > /tmp/video-link.md
mkdir -p /tmp/zipfix/reallocation-gaurav-bakale-mode && cp /tmp/video-link.md /tmp/zipfix/reallocation-gaurav-bakale-mode/
(cd /tmp/zipfix && zip -g ~/Documents/personal/NEU/computationSkepticism/reallocation_engine/reallocation-gaurav-bakale-mode.zip reallocation-gaurav-bakale-mode/video-link.md)
```
