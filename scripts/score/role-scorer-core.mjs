// role-scorer-core.mjs — importable decision core for the Chapter 11 scorer.

export const CONTRACT_VERSION = '1.1.0';

// CONFIG — every weight/threshold carries its provenance. Defaults reproduce
// Ch.11's worked example exactly. Items marked [VERIFY] are NOT pinned by the
// chapter; do not treat them as settled — confirm before publication.
export const CONFIG = Object.freeze({
  weights: Object.freeze({
    sponsorship: 0.35,   // [Ch.11] stated. Profile-conditional (see applyProfile).
    fit: 0.30,           // [Ch.11] stated. Model judgment.
    role_quality: 0.0,   // [VERIFY] unpinned; default reproduces Ch.11's worked example.
  }),
  apply_threshold: 0.30, // [Ch.11] decision threshold "near 0.3".
  consider_floor: 0.20,  // [VERIFY] lower edge of the Consider band; placeholder.
  gate_zero: 0.05,       // a gate at/below this is treated as closed → Skip (gated).
  soft_timeline_threshold: 0.6, // [VERIFY] below this, an otherwise-Apply role is Consider.
  soft_sponsorship_tiers: Object.freeze(['likely', 'possible', 'unknown']),
});

export const SOURCE_TYPES = Object.freeze({
  record: 'record',
  model: 'model-judgment',
  input: 'your-input',
});

const ALLOWED_SOURCES = new Set(Object.values(SOURCE_TYPES));
const RECOMMENDATIONS = new Set(['Skip', 'Consider', 'Apply']);

export class RoleValidationError extends Error {
  constructor(issues) {
    super('Role evidence failed validation');
    this.name = 'RoleValidationError';
    this.code = 'INVALID_INPUT';
    this.issues = issues;
  }
}

function roleIdForIssue(role) {
  return typeof role?.role_id === 'string' && role.role_id.trim() ? role.role_id : null;
}

function issue(issues, roleId, path, reason) {
  issues.push({ role_id: roleId, path, reason });
}

function validateUnitInterval(value, path, issues, roleId) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    issue(issues, roleId, path, 'must be a finite number in [0, 1]');
  }
}

function validateSource(value, path, issues, roleId) {
  if (typeof value !== 'string' || !ALLOWED_SOURCES.has(value)) {
    issue(issues, roleId, path, 'must be an allowed evidence source label');
  }
}

function validateEvidenceFactor(role, key, valueKey, required, issues, roleId) {
  const supplied = Object.prototype.hasOwnProperty.call(role, key);
  if (!supplied) {
    if (required) {
      validateUnitInterval(undefined, `${key}.${valueKey}`, issues, roleId);
      validateSource(undefined, `${key}.source`, issues, roleId);
    }
    return;
  }
  const evidence = role[key];
  if (evidence == null) {
    issue(issues, roleId, key, 'must be an evidence object');
    return;
  }
  if (typeof evidence !== 'object' || Array.isArray(evidence)) {
    issue(issues, roleId, key, 'must be an evidence object');
    return;
  }
  validateUnitInterval(evidence[valueKey], `${key}.${valueKey}`, issues, roleId);
  validateSource(evidence.source, `${key}.source`, issues, roleId);
}

function collectRoleIssues(role) {
  const issues = [];
  const roleId = roleIdForIssue(role);
  if (role == null || typeof role !== 'object' || Array.isArray(role)) {
    issue(issues, null, 'role', 'must be an object');
    return issues;
  }
  if (typeof role.role_id !== 'string' || !role.role_id.trim()) {
    issue(issues, null, 'role_id', 'must be a nonblank string');
  }

  validateEvidenceFactor(role, 'sponsorship', 'p', true, issues, roleId);
  validateEvidenceFactor(role, 'fit', 'p', true, issues, roleId);
  validateEvidenceFactor(role, 'liveness', 'factor', true, issues, roleId);
  validateEvidenceFactor(role, 'timeline', 'factor', true, issues, roleId);
  validateEvidenceFactor(role, 'role_quality', 'p', false, issues, roleId);

  if (role.override != null) {
    if (typeof role.override !== 'object' || Array.isArray(role.override)) {
      issue(issues, roleId, 'override', 'must be an object');
    } else {
      if (typeof role.override.decision !== 'string' || !RECOMMENDATIONS.has(role.override.decision)) {
        issue(issues, roleId, 'override.decision', 'must be Apply, Consider, or Skip');
      }
      if (typeof role.override.reason !== 'string' || !role.override.reason.trim()) {
        issue(issues, roleId, 'override.reason', 'must be a nonblank string');
      }
    }
  }
  return issues;
}

/** Validate one role's evidence without adding defaults or changing it. */
export function validateRole(role) {
  const issues = collectRoleIssues(role);
  if (issues.length) throw new RoleValidationError(issues);
  return role;
}

/** Aggregate every role's validation issues before allowing any score to be produced. */
export function validateRoles(roles) {
  if (!Array.isArray(roles)) {
    throw new RoleValidationError([{ role_id: null, path: 'roles', reason: 'must be an array' }]);
  }
  const issues = roles.flatMap(collectRoleIssues);
  if (issues.length) throw new RoleValidationError(issues);
  return roles;
}

// Profile-conditional weighting: weights are a function of the candidate's
// authorization profile, not constants.
export function applyProfile(weights, profile) {
  const w = { ...weights };
  const auth = (profile?.authorization || '').toLowerCase();
  const needsSponsor = profile == null
    ? true
    : !/citizen|permanent|green|gc|pr\b|no.?sponsor|authorized/.test(auth);
  if (!needsSponsor) w.sponsorship = 0;
  return { w, needsSponsor };
}

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const fmt = (x) => (x == null ? '—' : Number(x).toFixed(3));

export function scoreRole(role, weights, needsSponsor) {
  validateRole(role);
  const votes = [];
  const push = (key, obj, defSrc) => {
    const p = num(obj?.p);
    if (p == null) return;
    votes.push({ key, p, weight: weights[key] ?? 0, source: obj.source || defSrc });
  };
  push('sponsorship', role.sponsorship, SOURCE_TYPES.record);
  push('fit', role.fit, SOURCE_TYPES.model);
  push('role_quality', role.role_quality, SOURCE_TYPES.record);

  const voteSum = votes.reduce((sum, vote) => sum + vote.p * vote.weight, 0);

  const liveness = role.liveness.factor;
  const timeline = role.timeline.factor;
  const gates = [
    { key: 'liveness', factor: liveness, source: role.liveness?.source || SOURCE_TYPES.record },
    { key: 'timeline', factor: timeline, source: role.timeline?.source || SOURCE_TYPES.input },
  ];
  const gateProduct = gates.reduce((product, gate) => product * gate.factor, 1);
  const composite = voteSum * gateProduct;

  const closedGate = gates.find((gate) => gate.factor <= CONFIG.gate_zero);
  let rec;
  let reason;
  if (closedGate) {
    rec = 'Skip';
    reason = `gated: ${closedGate.key} ≈ ${fmt(closedGate.factor)} (a closed gate zeroes the composite regardless of votes)`;
  } else if (composite >= CONFIG.apply_threshold) {
    const tier = (role.sponsorship?.tier || '').toLowerCase();
    const softSponsor = needsSponsor && tier && CONFIG.soft_sponsorship_tiers.includes(tier);
    const softTimeline = timeline < CONFIG.soft_timeline_threshold;
    if (softSponsor || softTimeline) {
      rec = 'Consider';
      reason = `above threshold (${fmt(composite)}) but one soft spot: ${softSponsor ? `sponsorship tier "${role.sponsorship.tier}"` : `timeline ${fmt(timeline)}`}`;
    } else {
      rec = 'Apply';
      reason = `composite ${fmt(composite)} ≥ ${CONFIG.apply_threshold}, gates healthy`;
    }
  } else if (composite >= CONFIG.consider_floor) {
    rec = 'Consider';
    reason = `composite ${fmt(composite)} in the Consider band [${CONFIG.consider_floor}, ${CONFIG.apply_threshold})`;
  } else {
    rec = 'Skip';
    reason = `composite ${fmt(composite)} < ${CONFIG.consider_floor} — time is better spent elsewhere`;
  }

  let overridden = null;
  if (role.override && role.override.decision) {
    if (!role.override.reason || !String(role.override.reason).trim()) {
      overridden = { ...role.override, _warning: 'override WITHOUT a documented reason — ignored (Ch.11: that is just ignoring the math)' };
    } else {
      overridden = role.override;
    }
  }

  return {
    role_id: role.role_id ?? null,
    company: role.company ?? null,
    title: role.title ?? null,
    composite: Number(composite.toFixed(4)),
    recommendation: overridden && overridden.reason ? overridden.decision : rec,
    machine_recommendation: rec,
    reason,
    override: overridden,
    trace: {
      votes: votes.map((vote) => ({
        factor: vote.key,
        value: vote.p,
        weight: vote.weight,
        contribution: Number((vote.p * vote.weight).toFixed(4)),
        source: vote.source,
      })),
      vote_sum: Number(voteSum.toFixed(4)),
      gates: gates.map((gate) => ({ factor: gate.key, multiplier: gate.factor, source: gate.source })),
      gate_product: Number(gateProduct.toFixed(4)),
      arithmetic: `(${votes.map((vote) => `${vote.p}·${vote.weight}`).join(' + ') || '0'}) × ${gates.map((gate) => gate.factor).join(' × ')} = ${fmt(composite)}`,
    },
  };
}

export function scoreRoles(roles, profile) {
  validateRoles(roles);
  const { w, needsSponsor } = applyProfile(CONFIG.weights, profile);
  return roles.map((role) => scoreRole(role, w, needsSponsor));
}

export function renderMarkdown(scored, meta) {
  const output = [];
  output.push(`# Role Scorer report — ${meta.when}`);
  output.push(`\n*Bayesian Role Scorer (Ch.11). Weights: sponsorship ${meta.w.sponsorship}, fit ${meta.w.fit}, role_quality ${meta.w.role_quality} [role_quality weight is **[VERIFY]** — not pinned by the chapter]. Threshold ${CONFIG.apply_threshold}. ${meta.needsSponsor ? 'Profile requires sponsorship.' : 'Profile does NOT require sponsorship → sponsorship weight 0.'}*\n`);
  const by = (recommendation) => scored.filter((score) => score.recommendation === recommendation);
  output.push(`**Summary:** ${scored.length} roles → Apply ${by('Apply').length} · Consider ${by('Consider').length} · Skip ${by('Skip').length}. **Skip rate ${(by('Skip').length / scored.length * 100).toFixed(0)}%** ${by('Skip').length / scored.length >= 0.5 ? '(healthy — a good run skips at least half)' : '(below the ~50% a healthy run skips; check the inputs)'}.`);
  output.push('\n| Role | Composite | Rec | Why | Audit (term · value · weight · source) |');
  output.push('|---|---|---|---|---|');
  for (const score of [...scored].sort((a, b) => b.composite - a.composite)) {
    const audit = score.trace.votes.map((vote) => `${vote.factor} ${vote.value}·${vote.weight} [${vote.source}]`).join('; ')
      + ' × ' + score.trace.gates.map((gate) => `${gate.factor} ${gate.multiplier}[${gate.source}]`).join('×');
    const recCell = score.override && score.override.reason ? `${score.recommendation} ⟵ override` : score.recommendation;
    output.push(`| ${score.company || ''} — ${score.title || score.role_id || ''} | ${fmt(score.composite)} | **${recCell}** | ${score.reason} | ${audit} |`);
  }
  output.push('\n*Every term traces to its source. If you cannot explain a row term-by-term, distrust the recommendation before your confusion (Ch.11).*');
  return output.join('\n') + '\n';
}
