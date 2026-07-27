#!/usr/bin/env node
// hours-allocator.mjs — reallocate weekly bidding hours across gigs (A07 tool).
//
// The reallocation engine proper: ingests gig EVIDENCE records (from
// scripts/upwork/ingest.mjs), recomputes the composite the gig-scorer uses,
// and outputs a concrete move list — "move Q hours from gig A to gig B" —
// against a stated baseline, with Monte-Carlo uncertainty on every quantity.
//
// Objective (one plain sentence): maximize the sum over gigs of
// (hours × composite score) inside a fixed weekly hour budget with a per-gig
// cap. What that leaves out: proposal win-rates (no outcome data exists),
// learning value, client relationships, and burnout — the score is an
// observational proxy, not a causal estimate of income per hour.
//
// HARD STOP: this tool never executes a plan. It writes the recommendation
// with status PENDING_HUMAN_APPROVAL; only --approve-by "<name>" records a
// named human clearing the gate (P4), and even then the output is a plan
// document, not an action.
//
// Usage:
//   node scripts/allocate/hours-allocator.mjs <evidence.json> [--hours 10]
//     [--cap 2.5] [--draws 500] [--approve-by "<name>"] [--seed 7]
//
// Outputs: data/upwork/hour-allocation.json (agent log)
//          data/upwork/hour-allocation.md   (human report)   — P5: two readers.

import fs from 'node:fs';
import path from 'node:path';

// ── config (mirrors scripts/score/gig-scorer.mjs so the two agree) ───────────
const WEIGHTS = { ai_fit: 0.45, pay: 0.3, client_trust: 0.25 };
const GATE_ZERO = 0.05;      // gate factor at/below this → gig is out, full stop
const ELIGIBLE_FLOOR = 0.3;  // composite below this never receives hours
const STEP = 0.5;            // hours are allocated in half-hour chunks
const MIN_ELIGIBLE = 5;      // stop condition: refuse to allocate below this
const AI_FIT_JITTER = 0.15;  // ai_fit is a model judgment → widest uncertainty
const WEIGHT_JITTER = 0.2;   // ±20% on weights, renormalized

const round = (x, d = 2) => Number(x.toFixed(d));

// deterministic PRNG so runs are reproducible from the repo (mulberry32)
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function composite(g, w = WEIGHTS, aiShift = 0) {
  const ai = Math.min(1, Math.max(0, g.ai_fit.p + aiShift));
  const votes = ai * w.ai_fit + g.pay.p * w.pay + g.client_trust.p * w.client_trust;
  return votes * g.liveness.factor * g.time_fit.factor;
}

function gated(g) {
  return g.liveness.factor <= GATE_ZERO || g.time_fit.factor <= GATE_ZERO;
}

// greedy fill: hand out STEP-sized chunks to the highest-scoring eligible gig
// that still has cap room — simple, auditable, and optimal for a linear objective
function allocate(gigs, scores, budget, cap) {
  const hours = new Map(gigs.map((g) => [g.gig_id, 0]));
  const order = gigs
    .filter((g) => !gated(g) && scores.get(g.gig_id) >= ELIGIBLE_FLOOR)
    .sort((a, b) => scores.get(b.gig_id) - scores.get(a.gig_id));
  let left = budget;
  while (left >= STEP) {
    const next = order.find((g) => hours.get(g.gig_id) + STEP <= cap);
    if (!next) break;
    hours.set(next.gig_id, hours.get(next.gig_id) + STEP);
    left -= STEP;
    // round-robin at equal fill: resort so ties spread instead of stacking
    order.sort((a, b) =>
      (scores.get(b.gig_id) - hours.get(b.gig_id) / (cap * 4)) -
      (scores.get(a.gig_id) - hours.get(a.gig_id) / (cap * 4)));
  }
  return hours;
}

// baseline = what browsing does: equal hours across the newest eligible postings.
// The engine's output is a REALLOCATION away from this, so every move has a from.
function baselineAllocation(gigs, budget, cap) {
  const newest = gigs.filter((g) => !gated(g))
    .sort((a, b) => (b.posted_at || '').localeCompare(a.posted_at || ''))
    .slice(0, Math.ceil(budget / STEP / 2));
  const hours = new Map(gigs.map((g) => [g.gig_id, 0]));
  let left = budget; let i = 0;
  while (left >= STEP && newest.length) {
    const g = newest[i % newest.length];
    if (hours.get(g.gig_id) + STEP <= cap) { hours.set(g.gig_id, hours.get(g.gig_id) + STEP); left -= STEP; }
    i += 1;
    if (i > 1000) break;
  }
  return hours;
}

function movesBetween(base, rec, titles) {
  const deltas = [...rec.keys()].map((id) => ({ id, d: round(rec.get(id) - base.get(id), 1) }))
    .filter((x) => x.d !== 0);
  const from = deltas.filter((x) => x.d < 0).sort((a, b) => a.d - b.d);
  const to = deltas.filter((x) => x.d > 0).sort((a, b) => b.d - a.d);
  const moves = [];
  let fi = 0; let ti = 0;
  let give = from.length ? -from[0].d : 0;
  let need = to.length ? to[0].d : 0;
  while (fi < from.length && ti < to.length) {
    const q = round(Math.min(give, need), 1);
    if (q > 0) moves.push({ hours: q, from: from[fi].id, from_title: titles.get(from[fi].id), to: to[ti].id, to_title: titles.get(to[ti].id) });
    give -= q; need -= q;
    if (give <= 0.001) { fi += 1; give = fi < from.length ? -from[fi].d : 0; }
    if (need <= 0.001) { ti += 1; need = ti < to.length ? to[ti].d : 0; }
  }
  return moves;
}

function main() {
  const args = process.argv.slice(2);
  const inPath = args.find((a) => !a.startsWith('--')) || 'data/upwork/gigs.combined.evidence.json';
  const val = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
  const budget = Number(val('--hours', '10'));
  const cap = Number(val('--cap', '2.5'));
  const draws = Number(val('--draws', '500'));
  const seed = Number(val('--seed', '7'));
  const approver = val('--approve-by', null);

  const gigs = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const titles = new Map(gigs.map((g) => [g.gig_id, g.title]));

  // stop conditions — refuse rather than guess (house rule)
  const eligible = gigs.filter((g) => !gated(g) && composite(g) >= ELIGIBLE_FLOOR);
  if (eligible.length < MIN_ELIGIBLE) {
    console.error(`STOP: only ${eligible.length} eligible gig(s) (< ${MIN_ELIGIBLE}). ` +
      'Too few to rank honestly — pull fresh data instead of allocating on noise.');
    process.exit(2);
  }
  const blind = eligible.filter((g) => /not stated/.test(g.pay.note) && /unknown/.test(g.client_trust.note));
  const blindShare = blind.length / eligible.length;

  // point allocation
  const pointScores = new Map(gigs.map((g) => [g.gig_id, composite(g)]));
  const rec = allocate(gigs, pointScores, budget, cap);
  const base = baselineAllocation(gigs, budget, cap);

  // Monte-Carlo: jitter weights (±20%, renormalized) and ai_fit (model judgment)
  const rand = rng(seed);
  const mcHours = new Map(gigs.map((g) => [g.gig_id, []]));
  for (let k = 0; k < draws; k += 1) {
    const w = {};
    let sum = 0;
    for (const key of Object.keys(WEIGHTS)) { w[key] = WEIGHTS[key] * (1 + WEIGHT_JITTER * (2 * rand() - 1)); sum += w[key]; }
    for (const key of Object.keys(w)) w[key] /= sum;
    const shift = AI_FIT_JITTER * (2 * rand() - 1);
    const s = new Map(gigs.map((g) => [g.gig_id, composite(g, w, shift * (2 * rand()))]));
    const h = allocate(gigs, s, budget, cap);
    for (const g of gigs) mcHours.get(g.gig_id).push(h.get(g.gig_id));
  }

  const perGig = gigs.map((g) => {
    const hs = mcHours.get(g.gig_id).sort((a, b) => a - b);
    const mean = hs.reduce((a, b) => a + b, 0) / hs.length;
    const lo = hs[Math.floor(0.05 * hs.length)];
    const hi = hs[Math.floor(0.95 * hs.length)];
    const pFunded = hs.filter((x) => x >= STEP).length / hs.length;
    return {
      gig_id: g.gig_id, title: g.title, url: g.url,
      composite: round(pointScores.get(g.gig_id), 3),
      gated: gated(g),
      signal_blind: blind.includes(g),
      hours_baseline: base.get(g.gig_id),
      hours_recommended: rec.get(g.gig_id),
      hours_mc_mean: round(mean, 2), hours_p5: lo, hours_p95: hi,
      p_funded: round(pFunded, 2),
      unstable: pFunded > 0.2 && pFunded < 0.8,
    };
  }).sort((a, b) => b.hours_recommended - a.hours_recommended || b.composite - a.composite);

  const moves = movesBetween(base, rec, titles);
  const unstable = perGig.filter((x) => x.unstable && (x.hours_recommended > 0 || x.hours_baseline > 0));

  const plan = {
    _tool: 'hours-allocator',
    generated: new Date().toISOString(),
    input: inPath,
    objective: 'maximize Σ hours×composite within the weekly budget; leaves out win-rates, learning value, relationships, burnout',
    config: { budget_hours: budget, cap_per_gig: cap, step: STEP, weights: WEIGHTS, draws, seed, weight_jitter: WEIGHT_JITTER, ai_fit_jitter: AI_FIT_JITTER },
    status: approver ? 'APPROVED_PLAN' : 'PENDING_HUMAN_APPROVAL',
    hard_stop: {
      rule: 'no hour moves are executed by this tool; a named human must approve, and gigs flagged unstable require case-by-case review',
      approved_by: approver, approved_at: approver ? new Date().toISOString() : null,
    },
    stop_checks: { eligible: eligible.length, min_eligible: MIN_ELIGIBLE, signal_blind_share: round(blindShare, 2) },
    moves,
    allocation: perGig,
  };

  fs.mkdirSync('data/upwork', { recursive: true });
  fs.writeFileSync('data/upwork/hour-allocation.json', JSON.stringify(plan, null, 2));

  // human report (P5 — the other customer)
  const bar = (p) => '█'.repeat(Math.round(p * 10)).padEnd(10, '·');
  const lines = [];
  lines.push('# Weekly bidding-hour reallocation', '');
  lines.push(`- Generated: ${plan.generated} · input: \`${inPath}\` (${gigs.length} gigs, ${eligible.length} eligible)`);
  lines.push(`- Objective: ${plan.objective}`);
  lines.push(`- **Status: ${plan.status}**${approver ? ` — approved by ${approver}` : ' — no hours move until a named human approves'}`);
  lines.push(`- Signal-blind gigs (no pay AND no client history): ${blind.length}/${eligible.length} eligible — their rank is ai_fit alone; treat as unranked, not mid-ranked`, '');
  lines.push('## Moves (vs newest-first browsing baseline)', '');
  for (const m of moves.slice(0, 15)) lines.push(`- move **${m.hours}h** from “${m.from_title}” → “${m.to_title}”`);
  if (moves.length > 15) lines.push(`- … ${moves.length - 15} smaller moves in the JSON log`);
  lines.push('', '## Funded gigs — with uncertainty', '');
  lines.push('| hours | 90% range | P(funded) | stability | composite | gig |');
  lines.push('|---|---|---|---|---|---|');
  for (const x of perGig.filter((x) => x.hours_recommended > 0 || x.p_funded >= 0.2)) {
    lines.push(`| ${x.hours_recommended.toFixed(1)} | ${x.hours_p5.toFixed(1)}–${x.hours_p95.toFixed(1)} | ${bar(x.p_funded)} ${(x.p_funded * 100).toFixed(0)}% | ${x.unstable ? '⚠ unstable' : 'stable'} | ${x.composite} | ${x.title} |`);
  }
  lines.push('', '## Where not to trust this');
  lines.push(`- ${unstable.length} gig(s) flip in/out of funding under ±20% weight noise — the engine genuinely cannot rank them; a human picks.`);
  lines.push('- The composite is observational: it has never seen a proposal outcome. Treat "hours × score" as a prior, not a forecast of income.');
  fs.writeFileSync('data/upwork/hour-allocation.md', lines.join('\n') + '\n');

  console.log(`✓ ${gigs.length} gigs → ${eligible.length} eligible → ${perGig.filter((x) => x.hours_recommended > 0).length} funded across ${budget}h (cap ${cap}h)`);
  console.log(`  ${moves.length} move(s) vs baseline · ${unstable.length} unstable under MC (${draws} draws, seed ${seed})`);
  console.log(`  STATUS: ${plan.status}${approver ? ` (by ${approver})` : ' — pass --approve-by "<name>" after reading the report'}`);
  console.log('  data/upwork/hour-allocation.json  +  data/upwork/hour-allocation.md');
}

main();
