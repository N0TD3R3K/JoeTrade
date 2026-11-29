# Blueprint V2 company workspace and implementation contracts

November 28, 2026. This describes the first stage of
[the two-stage plan](../../../BLUEPRINT_V2_TWO_STAGE_PLAN.md), not the earlier
three-stage economy delivery. Policy authority remains with the owner and
formally effective rules.

## Product ownership and pages

Joe Banking owns **My Company** at `/company`: company reports, services,
customer receipts, employee agreements, revenue allocation and funded payroll.
Its native Banking session supplies the actor and CSRF protection. It does not
need a separate browser JoeSE session to open the workspace.

JoeSE retains Account Overview, Stock Listings, News, Posts and Discussion.
`/company` in JoeSE is a moved-page link; Account Overview also links directly to
Banking. Existing frozen share offers and stock orders remain exchange actions.
Posts keep their separate founder/ordinary-stock/frozen-share publishing scope.
Discussion posting is still unavailable.

The public `/rules` reader in Banking needs no session. It contains the full
JUTL draft and clearly identified JUEP/Operational Regulations design summaries.
The shared text/catalog can be reused when Stage 2 establishes an independent
rules hostname or deployment. No hostname or public deployment is selected here.

## Stage 1 endpoints and identity

| Endpoint | Permission and result |
| --- | --- |
| Banking `GET /v1/economy/companies` | Active member session; only founder/frozen-share reports from the verified exchange identity; bank adds its authoritative money report. Browser actor/customer query parameters are ignored. |
| Banking `POST /v1/economy/companies/register` | Session + origin + CSRF + idempotency; founder ownership and launch evidence are verified server to server before registration. Body cannot choose the owner. Creates only the existing zero-cash account/attribution. |
| Banking `POST /v1/economy/commands` | Existing command and manager/operator checks; moved forms use the native bank endpoint. No new policy approval permission is added. |
| Banking `GET /v1/rules` | Public draft version/readiness metadata and all 26 structured sanction references. No enforcement operation. |
| Exchange `GET /internal/banking/companies` | Configured Banking service only; linked Banking ID **and** JoeAuth subject must match an active member. Returns market-owned reports without calling Banking recursively. |
| Exchange `GET /internal/banking/company-registration` | Same service check plus registered-founder check; supplies launch attribution for the native registration command. |

Production configuration for the reverse ownership bridge:

- Banking `JOESE_API_URL=https://stock-api.joe-univer.se`.
- Banking secret `JOEAUTH_SERVICE_CLIENT_ID` and
  `JOEAUTH_SERVICE_CLIENT_SECRET`: a dedicated reviewed service app.
- Exchange `BANKING_CLIENT_ID` and `BANKING_APP_ID`: exact accepted Banking
  service identity; its token must be an EdDSA JoeAuth app token with the
  expected issuer, audience, subject, client/app identifiers and expiry.
- Existing member/staff JoeAuth apps remain independent. No token or secret is
  sent to the browser or written to documentation.
- Local-only service authentication reuses the existing matching private
  service secret, requires loopback endpoints and explicit demo flags. Only the
  existing Alice/Bob fixtures may have a null JoeAuth subject. Production does
  not accept that shortcut.

An absent connection is reported as unavailable, not an empty company list or
J$0. Access checks happen on the server. Ordinary market shares do not grant
reports; frozen shareholders receive aggregate reports rather than manager-only
customer receipts, employee details or payment controls.

## Company cash commitments

Migration `0005_company_commitments.sql` adds `company_cash_commitments` and the
read-only `company_spending_balances` view. It attributes old pending full
refunds exactly once. It does not post cash, convert capital, approve policy or
rewrite a journal. Existing commitments cannot be deleted or silently changed.

For a company:

```text
posted operating cash = existing bank account balance C
unheld cash = C - existing fund holds
committed cash = sum of active, unique economic commitments
available company spending = max(0, unheld cash - committed cash)
commitment shortfall = max(0, committed cash - unheld cash)
```

Commitments are liabilities/reservations against the same C, not cash accounts.
They can exceed current cash. Do not subtract them from total money supply or
count them as additional money. Do not represent a pending refund as a payment.

The first implemented commitment source is an approved full service refund.
New discretionary revenue-payroll must fit available company spending. The
ledger posting trigger enforces this too, including requests that bypass a
stale application calculation. Incoming revenue can fund old refunds before
it supports a new discretionary pool.

A refund posts its own receipt-linked settlement and closes its own commitment
in the same bank transaction. This avoids making it block itself. An obligation
payment may settle its own recorded amount while other obligations are still
underfunded; it may not create an overdraft or an extra discretionary debit.
This does not establish a general priority among existing debts. Stage 2 must
implement the approved manual-resolution/priority rules for insolvency.

An unavailable original recipient leaves a pending refund and commitment for
review. Repeating the request does not create another obligation or payment.
No one can substitute a personal recipient. An unavailable employee blocks the
whole existing allocation with a review reason instead of dropping that person
or reallocating their share. Stage 2 still needs persisted earned-wage claims,
reviewed payment exceptions and fixed-wage contracts.

## V2 calculations and rule data

`shared/economy/blueprint-v2.ts` provides integer-cent **preview** calculations:

- Standard J$5,000 only: K=J$1,000; C=J$4,000. Unsupported formation amounts fail
  rather than assuming a universal 20/80 rule.
- Acquisition reference K + 0.5C, rounding a half-cent up once. No automatic
  liability adjustment, fee, payment or ownership change is included. Final
  settlement must publish and consent to its approved rounding rule.

The company workspace identifies both as design previews. Existing launch terms
and legacy K are unchanged.

`shared/governance/jutl-v2.txt` is the complete legal appendix extracted from the
owner's blueprint. `sanctions-v2.json` retains 26 articles, four levels each,
unchanged fines and **already converted** punitive-freeze durations. Do not halve
them again. Other suspension durations retain their original values.

`registry.ts` defines draft metadata and the future effective-rule predicate:
formal published status, approval identity/time, publication/effective times,
content hash and public location are all required. This is an in-code draft
registry, **not** the Stage 2 durable approval workflow. Reading `/rules` does
not satisfy that predicate or authorize penalties. Current banking policy is a
separate existing versioned configuration and remains unchanged.

## Stage 2 page contracts

| Product and area | Required interaction and restrictions |
| --- | --- |
| Banking My Company / Treasury | Operating account statement, accepted commitments, liabilities, permissions, related-interest disclosures and spending approvals. |
| Banking My Company / Payroll | Revenue and capital funding sources; exact employee terms; fixed wages vs sharing; budgets, evidence, approval, due/paid lines and catch-up. No invented cap or owner-pay exemption. |
| Banking My Company / Contracts & Invoices | Company representatives offer/accept exact contract versions; one-time/milestone/subscription invoices; delivery evidence; original-company refunds. |
| Banking My Company / Ownership & Acquisition | Snapshot quote, K/C/L disclosure, expiry, relevant ownership consents, buyer funding, seller allocation, role transfer and recoverable settlement. Acquired shares stay frozen. |
| Banking Tax Bills & Penalties | Separate tax/fine/restitution/debt categories, responsible debtor, article/version, notice, appeal, collectible amount, partial payments and corrections. |
| Banking Redistribution & Assistance | Effective eligibility, program/period, funded commitment, application/review and payment history. No promise inferred from a draft allocation percentage. |
| Banking Reports & Cases | Report form; affected-party evidence summary, response, notice, appeal and status. No public personal evidence. |
| Banking Restrictions | Type, scope, actual asset/amount effect, start/expiry, review and legitimate-payment exception requests. |
| JoeSE Orders & History | Open/part-filled/filled/canceled orders, reservations and authenticated cancellation using existing APIs. |
| JoeSE market/community | Reporting/correction links; demand based on approved evidence rather than canceled submitted quantities. Posts remains in JoeSE; general forum requires its own design. |
| Console Company Finance | Payroll/refund/B2B audit, disclosed conflicts, spending permissions, due jobs and manual exceptions. |
| Console Fiscal Budgets & Clearing | Ownership attribution, source eligibility, receipt allocations, obligations, protected reserve, approvals and disbursements. |
| Console Investigations & Appeals | Independent investigator/decision/appeal roles, evidence, responses, reasoned decisions, sanction selection, stays, expiry and refunds. |
| Console Rules & Audit | Durable rule versions/approval/publication, permissions, effective dates, transitions, sensitive access logs and anonymized transparency. |
| Public rules website | Full approved JUTL/JUEP/Operations, effective and draft versions, article links, archives, changes, reporting/appeal instructions and privacy. |

## Durable Stage 2 transitions

- Formation: exact consent -> bank settlement intent -> bank posted receipt ->
  exchange shares/ownership completion -> reconciliation. Both databases need
  replayable outbox/inbox recovery; no shared transaction is assumed.
- B2B contract: draft -> offered -> accepted -> active -> completed/terminated.
  Invoice: issued -> reserved -> paid; underfunded stays unpaid.
- Acquisition: quote -> required consents -> funding reservation -> bank/asset
  settlement -> completed/recovering. Material snapshot changes require consent
  to a fresh quote. No managerial sale of someone else's shares.
- Case: reported -> triage -> investigation -> effective notice/response ->
  reasoned decision -> appeal window/appeal -> final/overturned -> recovery and
  closure. Protective holds are a separate authorized branch, never guilt.
- Fine: assessed -> appeal window/appealed -> collectible -> partial/full paid;
  reversal -> corrected/refunded. Tax items may proceed independently.
- Fiscal budget: eligible **received** net income -> approval and encumbrance ->
  funded payment -> reconciliation. Assessment, budget and cash are different.

## Remaining decisions and acceptance

Use the plan's pending-decision list. In particular, acquisition valuation may
be below company cash; decide whether it is mandatory or a reference, and set
owner-pay/related-party controls before opening settlement. Do not silently
replace the chosen formula with the optional liability formula.

The Stage 2 acceptance report maps the checks for funding contention, outage recovery,
common-cutoff cash classification, all-status members, privacy, sanctions,
exact expiry, duplicate prevention and long-run replay. Completed trades now supply the demand signal. Bounded receipt scans discover old payroll/tax periods. X remains source/owner-classified before an independently reviewed specific return; no automatic sweep is allowed. Passing checks does not approve policy.

## Stage 2 implementation (November 28, 2026)

Bank owns fixed work and weighted pool offers, source budgets, employee consent,
B2B contracts/milestones/current-period subscriptions, invoice acceptance, original
refunds, case notices, response extensions, independent decisions/appeals, scope
corrections, separate fines and restitution, funded procurement/hardship and
prefunded optional UBI installments. Working-data policy switches remain off.

Native views: `/company`, `/cases`, `/tax-bills`, `/assistance`, `/rates`
(as routed by the Banking navigation), and public `/rules`. Staff use Console →
Joe Bank for existing rates/treasury and Rules & cases for new scoped workflows.
A broad punitive asset scope is never inferred: its instrument/cash scope and
necessity are explicit. A different reviewer can narrow it without changing its
original start, fine or retained original scope. Ambiguous partial protective-time
credit defers restrictive materialization for a narrower reviewed scope.

Bank migrations 0006/0007 and exchange 0010 add these workflows without changing
existing balances. The supported acquisition mode is unanimous actual-owner plus
external-buyer consent; other control/minority models remain blocked. See
`blueprint-v2-transitions.md` for legacy capital and earlier freeze import review.
No production hostname, DNS setting, live JoeAuth registration, effective law,
new staff grant, UBI amount, fiscal percentages, issuance or new loan product was
approved by development. The Stage 2 TXT report records tests and local review.
