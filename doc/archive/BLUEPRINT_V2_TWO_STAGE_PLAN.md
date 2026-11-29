# JoeTrade Blueprint V2 — two-stage development plan

Prepared November 28, 2026 (America/New_York).

Status: **Stage 1 completed. Stage 2 implemented for local owner review November 28, 2026; policy activation and production configuration remain separately gated.**
See [the Stage 1 report](BLUEPRINT_V2_STAGE_1_REPORT_AND_STAGE_2_HANDOFF.txt) and [Stage 2 report and test guide](BLUEPRINT_V2_STAGE_2_REPORT_AND_TEST_GUIDE.txt).

Source: `JoeTrade_Design_Blueprint_V2.txt`. The latest owner decision moves
**My Company to Joe Banking**. JoeSE keeps trading, listings, News, Posts and
Discussion. The blueprint's status labels apply: an approved direction is not
an effective policy; proposals do not become active through development.

## Stage 1 — company workspace, money protection and rules foundations

Deliver a locally reviewable foundation while preserving existing accounts,
accepted contracts, holdings and journals.

1. Move existing My Company reports and management into Banking, with a
   shareable `/company` address and native Banking authentication. Preserve
   founder/frozen-share report eligibility and manager-only controls. Ordinary
   stock investments must not disclose company reports. JoeSE's old `/company`
   address becomes a clear link to Banking; remove it from JoeSE's main menu.
   Keep Posts and their separate publishing permissions in JoeSE.
2. Establish a narrow, authenticated Banking-to-JoeSE ownership/report bridge.
   Banking remains the sole cash ledger; no extra wallet or browser-supplied
   impersonation is introduced. Missing service configuration shows an error.
3. Show company operating cash, refund commitments, spending capacity, locked
   founding capital and market valuation separately. Protect approved pending
   refunds against new discretionary spending, including at ledger posting.
   Existing refund obligations are attributed without moving money. Preserve
   earned employee allocations when an employee is temporarily unavailable.
4. Add shared, validated V2 formation and acquisition preview calculations.
   These are explicitly design previews, not enabled formation/acquisition
   payments or a release of old founding capital.
5. Add a public Rules & Policies reading area in Banking at `/rules`, with the
   complete JUTL V2 draft, chapter navigation, draft/effective status, and clear
   JUEP/Operational Regulations design summaries. Establish version metadata
   and a reviewed 26-offense sanction catalog; retain draft status everywhere.
   The independent rules hostname/publication and effective-policy workflow
   are completed in Stage 2. Reuse this content rather than maintaining copies.
6. Update the member guide and relevant architecture/UI documentation. Record
   pending design decisions and detailed Stage 2 interfaces and acceptance work.
7. Run focused accounting, authorization and regression tests; type checks and
   builds; inspect the local desktop/mobile company and rules pages with both
   Alice and Bob. Write `BLUEPRINT_V2_STAGE_1_REPORT_AND_STAGE_2_HANDOFF.txt`.
   Leave the three local websites available for the owner's progress review.

Stage 1 does not activate new fiscal payments, fines, restrictions, issuance,
capital migration, acquisitions, B2B contracts, capital-funded wages, loans or
deposit interest. These need their Stage 2 workflows and effective approved terms.

## Stage 2 — economic workflows, governance and final acceptance

Begin only after the owner reviews Stage 1 and instructs continuation.

1. Complete versioned JUTL/JUEP/Operational Regulations approval, publication,
   effective dates, permissions and transition records. Publish the rules site
   at the separately selected location; retain public reading without sign-in.
2. Implement V2 standard formation (P -5,000; K +1,000; C +4,000), exact consent,
   durable cross-service recovery and once-only share issuance. Prepare a
   separate, reviewable legacy-capital migration; never assume its ratio.
3. Extend unified commitments to accepted fixed wages, capital-payroll budgets,
   invoices and other approved obligations. Implement both payroll sources,
   fair integer-cent allocation, employee contracts, owner-pay approval, real
   receipt dates, due-period catch-up and visible blocked obligations.
4. Complete B2B contracts, invoices, company representative acceptance,
   subscriptions/milestones, delivery evidence and original-payer refunds.
5. Complete acquisitions: versioned quotes, liabilities disclosure, ownership
   consent, management-role transfer, price-to-seller settlement and recovery.
   Keep settlement blocked until control/minority/consent rules are approved.
6. Build member reports, private cases, responses and appeals; Console triage,
   evidence, conflict checks, decisions, independent review and restrictions.
   Implement all 26 offense schedules, the one-time punitive-freeze conversion,
   exact expiry, overlapping-time credits and legitimate-payment exceptions.
   No allegation/automated alert alone may impose a fine or punitive freeze.
7. Add separate fine items to member/company Tax Bills, appeal stays, partial
   collection, restitution, payment arrangements and attributed reversals.
   Do not introduce negative balances, forced loans or automatic asset sales.
8. Classify clearing ownership and all monetary buckets at a common cutoff.
   Implement reviewed clearing returns and funded fiscal budgets: received tax,
   normal interest and finally available fines; procurement and hardship.
   Preserve the J$90,000 redistribution protection unless formally revised.
9. Only separately approved policies may activate fiscal percentages, UBI,
   issuance, new loan terms or savings interest. Otherwise leave them disabled
   with clear availability text. Do not create a separate JCF institution.
10. Fix the remaining market-demand/canceled-order issue, add member order
    history/cancellation, finish money-supply reporting and bounded catch-up.
    Discussion remains a separately specified feature, not an assumed forum.
11. Complete responsive UI and guide updates across Banking/JoeSE/Console;
    run blueprint T01–T24, cross-service interruption/concurrency recovery,
    authorization/privacy tests and long-run isolated-ledger replay. Fix
    failures, record migration/rollback procedures, and run all three local
    websites with Alice/Bob for final owner testing. Do not deploy or change DNS
    as part of a local review.

## Decisions that must not be invented during coding

- Legacy K migration, nonstandard formation amounts and liquidation rights.
- Acquisition approval thresholds, minority rights, fees and optional L formula.
- Capital-payroll caps, owner-pay reviewers and existing-obligation priority.
- Hardship criteria, procurement appropriations and historical clearing ownership.
- 40/30/20/10 allocation, J$50 UBI, four-week commitments and issuance conditions.
- Loan/savings approval; effective JUTL date, independent reviewers, retention
  policy and draft procedural parameters.

Unsettled decisions block the affected new action rather than unrelated existing
trading or banking. Tests use isolated data; previews must not move working cash.
