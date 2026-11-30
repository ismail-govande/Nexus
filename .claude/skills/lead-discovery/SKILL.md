---
name: lead-discovery
description: Run or review NEXUS lead generation — find real businesses with no official website, verify, save, report. Use when asked to find leads or review a lead run.
---
1. `npm run leads:status` — see coverage, last runs and whether Claude is connected.
2. Automated run: `npm run leads:run -- --target 20` (needs Claude connected). Imported research: `npm run leads:import -- <file.json>`.
3. Review `data/reports/<date>/lead-report-*.md`: counts must reconcile (researched = qualified + uncertain + website found + duplicates + invalid). Fewer than the target is a valid result.
4. Spot-check three leads against their sources before reporting success.
Never fabricate a lead, a source or a count.
