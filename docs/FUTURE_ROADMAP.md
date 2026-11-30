# NEXUS future roadmap

Phases 1–10 are tracked in DEVELOPMENT_STATUS.md and the in-app Roadmap. This file holds what is intentionally **not** being built yet.

## Phase 11 — NEXUS FINANCE: The Creator Loom Business Financial Command Centre
**Status: documented only. Do not implement until the core operating system is stable.**

Goal: manage agency finances in one place, as a separate module in the main navigation.

Planned features: payments, transactions, invoices, customers, subscriptions, recurring maintenance payments, expenses, revenue analytics, profit tracking, outstanding invoices, cash flow, financial reports, payment-gateway integrations.

Potential integrations (subject to account and country eligibility): Stripe, Razorpay, other authorised providers.

Target workflow: Client → Proposal → Project → Invoice → Payment → **verified payment webhook** → client record update → project record update → revenue analytics.

Rules:
- Distinguish revenue, refunds, expenses, profit and outstanding receivables.
- Never fabricate a payment confirmation; only a verified provider webhook marks an invoice paid.
- Payment credentials stay on the backend; no card data is stored by NEXUS.
- The $30,000 monthly revenue goal is tracked from real payments and is never presented as a guarantee.

## Other deferred items
- Packaged desktop installers (bundle name, icon set, notarisation) once a desktop release is wanted.
- Optional n8n integration for automations.
