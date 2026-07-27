#!/usr/bin/env node
// gigo-gate.mjs — data-quality gate the allocator input must pass (A07, component 2).
//
// The quality standard, stated so a human could check any record by hand:
//   Q1  title is a role, not a page fragment: no newline, 1–12 words, ≥ 4 chars
//   Q2  description exists and is ≥ 80 chars (enough text to judge anything)
//   Q3  record is not site boilerplate (DevTube/"Coded at night" scrape artifacts)
//   Q4  posting is actually remote-workable: description does not carry an
//       on-site block ("LOCATION: <city> ... SHIFT") with no remote mention
//   Q5  gig_id and url present (traceable to source — P3)
//
// Records that fail are NOT deleted: they are written to a rejects file with the
// named check they failed, so the rejection itself is auditable evidence.
//
// Usage: node scripts/allocate/gigo-gate.mjs <raw.json> [<raw2.json> ...]
//        writes data/upwork/gigs.gated.json (survivors, raw schema)
//               data/upwork/gigs.gated-rejects.json (failures + reasons)

import fs from 'node:fs';

const CHECKS = [
  ['Q1-title-shape', (g) => {
    const t = (g.title || '').trim();
    const words = t.split(/\s+/).filter(Boolean).length;
    return t.length >= 4 && !t.includes('\n') && words >= 1 && words <= 12;
  }],
  ['Q2-description-substance', (g) => (g.description || '').trim().length >= 80],
  ['Q3-not-boilerplate', (g) => !/coded at night under caffeine|no ads, no tracki/i.test(g.description || '')],
  ['Q4-actually-remote', (g) => {
    const d = g.description || '';
    const onsite = /LOCATION:\s*[A-Z][a-z]+.*SHIFT/s.test(d);
    return !onsite || /remote|work from home|wfh/i.test(d);
  }],
  ['Q5-traceable', (g) => Boolean(g.gig_id && g.url)],
];

const files = process.argv.slice(2);
if (!files.length) { console.error('usage: gigo-gate.mjs <raw.json> [...]'); process.exit(1); }

const pass = [];
const rejects = [];
for (const f of files) {
  for (const g of JSON.parse(fs.readFileSync(f, 'utf8'))) {
    const failed = CHECKS.filter(([, ok]) => !ok(g)).map(([name]) => name);
    if (failed.length) rejects.push({ gig_id: g.gig_id, title: (g.title || '').slice(0, 60), source: f, failed });
    else pass.push(g);
  }
}

fs.writeFileSync('data/upwork/gigs.gated.json', JSON.stringify(pass, null, 2));
fs.writeFileSync('data/upwork/gigs.gated-rejects.json', JSON.stringify(rejects, null, 2));

const byCheck = {};
for (const r of rejects) for (const c of r.failed) byCheck[c] = (byCheck[c] || 0) + 1;
console.log(`GIGO gate: ${pass.length} passed · ${rejects.length} rejected`);
for (const [c, n] of Object.entries(byCheck).sort((a, b) => b[1] - a[1])) console.log(`  ${c}: ${n}`);
console.log('  data/upwork/gigs.gated.json  +  data/upwork/gigs.gated-rejects.json');
console.log('  next: node scripts/upwork/ingest.mjs --in data/upwork/gigs.gated.json --out data/upwork/gigs.gated.evidence.json');
