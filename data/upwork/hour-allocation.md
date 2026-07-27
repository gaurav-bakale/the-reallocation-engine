# Weekly bidding-hour reallocation

- Generated: 2026-07-27T16:34:36.435Z · input: `data/upwork/gigs.gated.evidence.json` (129 gigs, 102 eligible)
- Objective: maximize Σ hours×composite within the weekly budget; leaves out win-rates, learning value, relationships, burnout
- **Status: PENDING_HUMAN_APPROVAL** — no hours move until a named human approves
- Signal-blind gigs (no pay AND no client history): 89/102 eligible — their rank is ai_fit alone; treat as unranked, not mid-ranked

## Moves (vs newest-first browsing baseline)

- move **1h** from “Graduate Analyst” → “Senior Independent Software Developer”
- move **1h** from “Current Vacancies” → “Senior Independent Software Developer”
- move **1h** from “Why Join Us” → “Senior Independent AI Engineer / Architect”
- move **1h** from “Join the Family” → “Senior Independent AI Engineer / Architect”
- move **1h** from “Walgreens” → “Business Development Representative”
- move **0.5h** from “Starbucks” → “Business Development Representative”
- move **0.5h** from “Starbucks” → “Executive Assistant”
- move **0.5h** from “ALL JOBS” → “Hawg Ops”
- move **0.5h** from “ALL JOBS” → “Freelance Photo Retoucher”
- move **0.5h** from “Book recommendation” → “Brand Content & Communications Associate Manager”
- move **0.5h** from “Book recommendation” → “Analista de Suporte N1 JR”
- move **0.5h** from “https brokehipster.com listings lloyds bank” → “Ecommerce Specialist”
- move **0.5h** from “https brokehipster.com listings lloyds bank” → “Head of Operations”
- move **0.5h** from “URBAN” → “Tech Lead Full-Stack Rails Engineer”

## Funded gigs — with uncertainty

| hours | 90% range | P(funded) | stability | composite | gig |
|---|---|---|---|---|---|
| 2.0 | 1.0–2.0 | ██████████ 100% | stable | 0.788 | Senior Independent Software Developer |
| 2.0 | 1.5–2.0 | ██████████ 100% | stable | 0.788 | Senior Independent AI Engineer / Architect |
| 1.5 | 1.0–1.5 | ██████████ 100% | stable | 0.743 | Business Development Representative |
| 0.5 | 0.0–0.5 | █████████· 89% | stable | 0.668 | Tech Lead Full-Stack Rails Engineer |
| 0.5 | 0.0–0.5 | ████······ 38% | ⚠ unstable | 0.638 | URBAN |
| 0.5 | 0.0–0.5 | ████······ 37% | ⚠ unstable | 0.638 | Executive Assistant |
| 0.5 | 0.0–0.5 | ████······ 41% | ⚠ unstable | 0.638 | Hawg Ops |
| 0.5 | 0.0–0.5 | ████······ 41% | ⚠ unstable | 0.638 | Freelance Photo Retoucher |
| 0.5 | 0.0–0.5 | ████······ 37% | ⚠ unstable | 0.638 | Brand Content & Communications Associate Manager |
| 0.5 | 0.0–0.5 | ████······ 41% | ⚠ unstable | 0.638 | Analista de Suporte N1 JR |
| 0.5 | 0.0–0.5 | ████······ 38% | ⚠ unstable | 0.638 | Ecommerce Specialist |
| 0.5 | 0.0–0.5 | ████······ 38% | ⚠ unstable | 0.638 | Head of Operations |
| 0.0 | 0.0–0.5 | ████······ 36% | ⚠ unstable | 0.638 | Marketing Designer |
| 0.0 | 0.0–0.5 | ████······ 40% | ⚠ unstable | 0.638 | Content Creator DAZN |
| 0.0 | 0.0–0.5 | ████······ 36% | ⚠ unstable | 0.638 | VP of Strategic Partnerships &amp; Growth |
| 0.0 | 0.0–0.5 | ███······· 34% | ⚠ unstable | 0.638 | https phase.community job_role physical fitness |
| 0.0 | 0.0–0.5 | ███······· 34% | ⚠ unstable | 0.638 | https phase.community job_role teachers |
| 0.0 | 0.0–0.5 | ████······ 35% | ⚠ unstable | 0.638 | Officer |
| 0.0 | 0.0–0.5 | ███······· 34% | ⚠ unstable | 0.638 | Freelance 3D Architectural Modeller UK Hours |
| 0.0 | 0.0–0.5 | ███······· 30% | ⚠ unstable | 0.638 | Architect CAD &amp; Construction Documentation |
| 0.0 | 0.0–0.5 | ████······ 37% | ⚠ unstable | 0.638 | Junior Procurement Specialist |
| 0.0 | 0.0–0.5 | ███······· 30% | ⚠ unstable | 0.638 | Compliance Administrator |
| 0.0 | 0.0–0.5 | ███······· 30% | ⚠ unstable | 0.638 | Performance Marketing Lead |
| 0.0 | 0.0–0.5 | ███······· 30% | ⚠ unstable | 0.638 | Animal Cruelty Case Specialist |
| 0.0 | 0.0–0.5 | ███······· 31% | ⚠ unstable | 0.638 | Executive Assistant |
| 0.0 | 0.0–0.5 | ███······· 28% | ⚠ unstable | 0.638 | Operations Coordinator |
| 0.0 | 0.0–0.5 | ███······· 31% | ⚠ unstable | 0.638 | Asesor Ventas Remoto â¬1.800 Al Mes Remoto Sin Experiencia |
| 0.0 | 0.0–0.5 | ███······· 26% | ⚠ unstable | 0.638 | Business Development Manager |
| 0.0 | 0.0–0.5 | ███······· 32% | ⚠ unstable | 0.638 | Senior DevOps Engineer |
| 0.0 | 0.0–0.5 | ███······· 30% | ⚠ unstable | 0.638 | Senior AI Engineer |
| 0.0 | 0.0–0.5 | ████······ 38% | ⚠ unstable | 0.63 | Freelance Writer |

## Where not to trust this
- 8 gig(s) flip in/out of funding under ±20% weight noise — the engine genuinely cannot rank them; a human picks.
- The composite is observational: it has never seen a proposal outcome. Treat "hours × score" as a prior, not a forecast of income.
