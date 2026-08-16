#!/usr/bin/env node
// role-scorer.mjs — the Bayesian Role Scorer (book Chapter 11).
// The decision core: combine the upstream evidence numbers into one auditable
// recommendation per role — Apply / Consider / Skip.
//
//   Composite = ( Σ vote_i · weight_i ) × liveness × timeline
//
// Votes are graduated (sponsorship, fit, role-quality). Liveness and timeline
// are GATES — multipliers, not addends — so a ghost posting or an impossible
// start date zeroes the composite no matter how strong the votes (Ch.11 §"Why
// liveness and timeline are multipliers"). Threshold ≈ 0.3.
//
// THE WHOLE POINT IS AUDITABILITY (Ch.11 §"The cautionary mirror"): every term
// is emitted with its value AND its source type — record / model-judgment /
// your-input — and the arithmetic is shown. A recommendation you cannot trace
// to its sources is one to distrust.
//
//   node scripts/score/role-scorer.mjs <roles.json> [--profile p.json] [--out-dir dir] [--md report.md]
//
// This script COMBINES; it does not compute the components (those are the
// upstream feeds: Ch.7 sponsorship, Ch.8 liveness, Ch.9 role quality, Ch.10
// timeline, and the model-judged fit). Input = a list of role-evidence records.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, RoleValidationError, applyProfile, renderMarkdown, scoreRoles } from './role-scorer-core.mjs';

function readRoles(source) {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(source, 'utf8'));
  } catch {
    throw new RoleValidationError([{ role_id: null, path: 'input', reason: 'must be valid JSON' }]);
  }
  if (Array.isArray(payload)) return payload;
  if (payload != null && typeof payload === 'object' && Array.isArray(payload.roles)) return payload.roles;
  throw new RoleValidationError([{ role_id: null, path: 'roles', reason: 'must be an array or an object with a roles array' }]);
}

function main() {
  const args = process.argv.slice(2);
  const src = args.find((a) => !a.startsWith('--'));
  if (!src || !fs.existsSync(src)) { console.error('Usage: role-scorer.mjs <roles.json> [--profile p.json] [--out-dir dir] [--md report.md]'); process.exit(2); }
  const pi = args.indexOf('--profile'); const profile = pi >= 0 ? JSON.parse(fs.readFileSync(args[pi + 1], 'utf8')) : null;
  const oi = args.indexOf('--out-dir'); const outDir = oi >= 0 ? args[oi + 1] : path.dirname(src);
  const mi = args.indexOf('--md'); const mdOut = mi >= 0 ? args[mi + 1] : path.join(outDir, 'role-scores.md');

  const { w, needsSponsor } = applyProfile(CONFIG.weights, profile);
  let scored;
  try {
    const roles = readRoles(src);
    scored = scoreRoles(roles, profile);
  } catch (error) {
    if (!(error instanceof RoleValidationError)) throw error;
    for (const issue of error.issues) {
      const role = issue.role_id == null ? '' : ` (role ${issue.role_id})`;
      console.error(`INVALID_INPUT ${issue.path}: ${issue.reason}${role}`);
    }
    process.exitCode = 2;
    return;
  }

  const meta = { when: new Date().toISOString().slice(0, 10), w, needsSponsor };
  fs.mkdirSync(outDir, { recursive: true });
  const jsonOut = path.join(outDir, 'role-scores.json');
  fs.writeFileSync(jsonOut, JSON.stringify({ _scorer: 'bayesian-role-scorer', _chapter: 11, generated: meta.when, config: CONFIG, profile_needs_sponsorship: needsSponsor, roles: scored }, null, 2));
  fs.writeFileSync(mdOut, renderMarkdown(scored, meta));

  const by = (r) => scored.filter((s) => s.recommendation === r).length;
  console.log(`✓ scored ${scored.length} roles → Apply ${by('Apply')} · Consider ${by('Consider')} · Skip ${by('Skip')} (skip ${(by('Skip') / scored.length * 100).toFixed(0)}%)`);
  console.log(`  ${path.relative(process.cwd(), jsonOut)}  +  ${path.relative(process.cwd(), mdOut)}`);
  for (const s of scored) if (s.override?._warning) console.warn(`  ! ${s.company}: ${s.override._warning}`);
}

const realPath = (file) => {
  try { return fs.realpathSync(file); } catch { return null; }
};
const argvPath = process.argv[1] && realPath(path.resolve(process.argv[1]));
const isMain = argvPath != null && argvPath === realPath(fileURLToPath(import.meta.url));
if (isMain) main();
