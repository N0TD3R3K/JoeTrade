# JoeTrade 1.0.1-beta: Stage 1 design and implementation contract

Updated November 30, 2026, America/New_York. The
[three-stage plan](JOETRADE_NEXT_FIX_AND_API_PLAN_2026-11-30.txt) contains the
owner's selected mechanisms. This file connects those decisions to the source,
screen flows and Stage 2 work. J$ remains fictional and nonredeemable.

## Implementation status

| Area | Stage 1 source | Stage 2 integration |
| --- | --- | --- |
| Saved recipients | Native private CRUD, member/company/bank selection | Acceptance testing and polish |
| Company search | Debounced dropdown, partial handles, receiving numbers, selected `@handle` | Public company mappings after admission |
| Limit prices | Exact cent parsing and buy/sell fields, passed to existing API | Minute eligibility, common execution price, book display |
| New loans and savings | Selected rules, pure calculations, additive tables | Posting, commitments, acceptance, jobs, Console controls |
| Private-to-public admission | Integer share math and stable company/admission mappings | Owner wizard, locks, inventory and primary settlement |
| Minute market and charts | Pure matching, indicative estimates, bands, candle contracts | Worker, receipts, recovery, actual-trade chart API/UI |
| Fixed billing | Immutable terms/replacement decision contract | Replacement notices, cancellation and fresh acceptance |
| External APIs | Existing delegated routes preserved, honest capabilities | Scoped v2 adapters and company grants from Appendix A |

The new economic engines are inactive. Both services expose public
`GET /v1/capabilities`; inspect flags rather than infer readiness from the version
number. Banking enables contacts only when its table is installed. JoeSE reports
`stockMatching: legacy-immediate`, with `minuteMatching`, `singleExecutionPrice`
and `tradeCandles` false. No new reserve policy is activated by a migration.

## Shared contracts and money

`Universe/shared/releases/v101.ts` records the selected version and rules.
All money uses checked integer cents. Interest uses integer parts per million
per week and BigInt numerators; a fractional-cent remainder carries forward.
Timestamps are Unix seconds. Week durations are 604,800 elapsed seconds; the
market calendar uses `America/New_York` and the existing 14:00–22:00 session with
one closing batch at 22:00.

Monetary supply is the sum of mutually exclusive cash accounts: personal cash,
savings principal/cash, company operating cash, bank reserves, locked capital,
funded clearing and other classified cash. Holds are portions of those balances.
Share values, loan receivables and negative issuance offsets are excluded.

| Operation | Cash path | Supply effect |
| --- | --- | --- |
| Once-only opening grant | Issuance → member | +J$10,000 |
| Approved reserve capital increase | Issuance → reserve | +approved difference |
| Member/company loan | Reserve → borrower; debt recorded separately | No change |
| Repayment and paid interest | Borrower → reserve | No change |
| Savings funding/withdrawal | Member ↔ own savings | No change |
| Funded savings interest | Reserve → savings/member | No change |
| Public admission lock | Company operating → locked capital | No change |
| Primary share purchase | Buyer → company, disclosed fees → fee account | No change |
| Secondary share trade | Buyer → seller, disclosed fees → fee account | No change |
| Service, subscription, wage, tax, refund | Existing classified cash → recipient | No change |

`planCapitalIncrease` calculates the difference from proven issued capital,
then adds it to the *actual* reserve. For example, a J$100,000 capital basis and
J$92,000 remaining cash produce a J$400,000 increase and J$492,000 actual cash.
A retry at a J$500,000 capital basis produces zero additional issuance. It never
overwrites the reserve with J$500,000. The future command must atomically post
the balanced journal, capital event and operation receipt.

## Loans, savings and reserve protection

The capital target is J$500,000; the retained 90% protection floor is J$450,000.
Maximum outstanding/committed principal is J$50,000: members J$20,000, companies
J$30,000. These are ceilings; actual free cash can make availability lower.

Let R be actual reserve cash, E protected deposit-interest commitments, C other
protected cash, and O all reserved loan offers. New credit headroom is bounded by
`max(0, R - 450000 - E - C - O)` and by the remaining total and borrower-pool
ceilings. The old `bank_cash_commitments` table already protects fiscal/refund
cash; Stage 2 must count it once in C, alongside other protected receipts/fines.
New product obligations use the separate `bank_program_commitments` table.

Members may request J$100–J$1,000; companies J$1,000–J$30,000 within their pool.
Initial terms are 2/4 weeks and one active loan per borrower. A company manager
acts for the company; the company owns the debt. Offers expire after 48 hours,
reserve capacity before acceptance, freeze the quoted weekly Joe Rate and require
native acceptance. Interest is simple on outstanding principal. Weekly principal
installments conserve every cent. Disbursement does not update stock prices.

An unpaid scheduled principal amount has 24 hours without an overdue fee. The
cutoff assessment is 1% of overdue scheduled principal, rounded once to cents,
capped at J$10 for the entire loan. A zero-rounded assessment still records the
once-only decision. Later retries must not reassess it. Preserve the accepted
terms and evidence of payment times, especially when a worker runs late.

Demand savings follow the applied public weekly rate history. New enrollment
and continuation require funded interest protection, including a ceiling buffer.
Accrual splits at rate/principal changes; interest compounds only after an actual
credit. When a weekly continuation cannot be funded, return the principal and
earned funded interest through the designed payout path.

| Fixed product | Weekly simple rate | Full-term interest |
| --- | --- | --- |
| 2 weeks | 1.000% | 2% of principal |
| 4 weeks | 1.500% | 6% of principal |
| 8 weeks | 2.250% | 18% of principal |

Reserve the full fixed interest obligation on acceptance. Early exit returns
principal and the lesser of earned fixed interest and elapsed weighted demand
interest. It carries no principal penalty. A floating demand rate can exceed
fixed rates; the comparison screen must show this risk without promising the
floating rate will remain high. Fixed interest does not compound within a term.

New savings accrual rows cannot overlap, change or disappear. Positive earned
cash requires a posted reserve-funded journal proving the credit to that savings
account. Stage 2 must atomically advance the checkpoint, settle the corresponding
commitment and preserve legacy deposits/accepted terms during cutover.

## Public admission and finite shares

The admission wizard belongs in Banking's **My Company** workspace. Keep the
existing company ID, owners/managers, receiving number, contracts, subscriptions,
loan obligations and history. A public investor receives shares and public
information; investing does not confer bank-account authority.

1. Show total cash C0, available cash, debt/commitments and the exact J$1,000 lock.
   C0 must be at least J$5,000; at least J$1,000 must be available to lock.
2. The owner selects total post-offer shares N, public shares Q and initial price P.
   Require `Q/N >= 50%`, `P >= J$5`, `Q*P >= J$2500`, and `N*P >= C0`.
   The last check makes the offer worth at least its fraction of pre-lock cash.
3. Show founder/public percentages, offered proceeds, lock and account continuity.
   Recommend discussion among managers. Require the owner's native confirmation.
4. Commit one lock/admission operation, publish a finite share inventory, reconcile
   both systems and disclose the first eligible public session.

Example: C0=J$5,000, N=1,000, Q=500, P=J$5. Admission moves J$1,000 from operating
cash to locked capital; J$4,000 remains operating cash. The 500 offered shares
seek J$2,500 from buyers. Filled primary purchases add those existing buyer funds
to the company, before disclosed fees. Share creation alone adds no cash. A
failed/retried publication cannot lock another J$1,000 or duplicate inventory.
Secondary sales pay the selling shareholder. Sold-out primary stock does not
replenish automatically or force a synthetic first resale.

## Minute settlement, price limits and K-lines

`market-v101.ts` is a pure planning module, not a live matcher. Only funded,
eligible orders accepted by the server before a frozen sequence cutoff enter
the batch. Bids sort highest first, asks lowest first; equal prices use acceptance
sequence. Skip self trades, support partial fills and retain the original limits.
A crossing pair settles at the older resting order's limit, a common execution
price within both limits. A bid at J$20.05 against an older J$20.00 ask therefore
executes at J$20.00. Release the buyer's unused reserved difference as appropriate.

The order ticket already accepts maximum buy/minimum sell prices in Stage 1,
using the existing API. Stage 2 changes the matching engine at a closed-session
cutover: recover old operations at their saved terms, cancel/release remaining
legacy orders and request fresh orders under the disclosed new rules.

The internal tick protocol is:

1. Own the market mutex under a `tick_v101_...` parent and a recoverable lease;
   snapshot accepted order cutoff and publish revision.
2. Persist immutable intended fills and stable financial operation keys.
3. Obtain a branded internal child authority. `authorizeTickChild`/`assertTickChild`
   verify the lease, fill and owned parent lock. HTTP fields cannot forge it.
4. Stage 2 adds the child execution branch to `financial-operations.execute`:
   bypass parent reacquisition only with that authority; bind the financial child
   to its intended fill in the same transaction that creates the operation.
5. Resolve a definitive Banking receipt before changing ownership/order quantities.
   Preserve ambiguous outcomes for replay using the original immutable key.
6. Commit exchange effects and receipt once; publish actual price/candles only
   from committed children. Complete/release the parent only after all children
   are terminal. Expired leases require recovery, not deletion of pending intent.

Stage 1 provides the authority/lease checks and schemas; step 4 and the worker
orchestrator remain Stage 2 work. Both the API's legacy recovery and the old
worker now protect versioned parent locks from age-based cleanup/restart.

Daily bands use previous close: `ceil(80%)` to `floor(120%)`, excluding the first
public session. A settled boundary trade halts the listing for that session;
stop additional fills, cancel remaining orders and release holds. Pause private
share sales in the same company. A market boundary halt is separate from legal,
manual or company suspensions, which must not be cleared by the next-day reset.

The last traded price changes only on settlement. Quiet minutes keep the market
clock running without fabricated volume. A distinct indicative estimate may
change using smoothed order imbalance, deterministic minute noise and eligible
news: the current pure model bounds the step to 0.15% and distance from last trade
to 2%, respects the daily band and a valid two-sided spread, and returns no estimate
for a crossed/disjoint spread. It never edits a member's limit or creates cash.

Main K-lines aggregate actual, deduplicated settled trades. Sort by timestamp and
execution sequence; preserve OHLC and integer quantity units. Quiet intervals may
carry the last known close with zero volume; before a first trade values remain
unknown. Store `trade`, `indicative` and `legacy_quote` series separately. A random
legacy quote history cannot become real trade candles by changing its label.

## Screen flows and member-guide changes

| Screen | Layout/interaction contract |
| --- | --- |
| Banking Transaction: member | Select/search, save a private nickname, review verified recipient and amount, then existing wire acceptance flow |
| Banking Transaction: company/bank | Saved recipients or keyboard dropdown; name, `@handle`, receiving number in results and selected green card; exact native review; bank fallback receipt retains manual-review notice |
| Banking Loans | Borrower selector, pool/actual-cash availability with help, application, immutable offer/expiry, consent, installments, grace countdown, receipt history |
| Banking Deposits | Demand/fixed comparison, weekly and term yields, floating-rate warning, funded availability, native acceptance, position/accrual view, withdrawal/maturity review |
| My Company: go public | Eligibility → share/price inputs → percentages/cash/debt/lock review → owner consent → recoverable publication status |
| JoeSE listing | Separate last/bid/ask/indicative labels; desired price and reservation estimate; pending-next-tick/partial/halted states |
| JoeSE chart | 1D/1W/1M/ALL actual ranges and matching intervals, real K-lines, quiet gaps, source/as-of labels; current range buttons await this implementation |
| Company subscriptions | Immutable fixed product version, current subscribers/paid-through date, replacement notice, fresh member acceptance |
| Console Joe Bank | R/floor/E/C/headroom by pool, versioned capital event, loan review, funded savings runway, due/recovery jobs and help descriptions |
| Console Market | Parent lease/children/receipts, book cutoff/revision, daily halt cause, admission inventory and recovery health |

The existing public member guide stays accurate to active features. Stage 2 must
add full walkthroughs of the selected loan/savings products, money paths, admission,
limit orders, quiet charts, halts and subscription price replacement as those
features become usable. Document saved recipients and native confirmation in the
same pass. Posts/discussions and the existing law/restriction explanations remain.

## APIs, adapters and deployment boundary

Implemented new native endpoints:

| Method/path | Contract |
| --- | --- |
| GET `/v1/capabilities` | Public flags in Banking/JoeSE, no personal balances |
| GET `/v1/contacts?before=...` | Own contacts, up to 50 plus next cursor, current target availability |
| POST `/v1/contacts` | Stable recipient type/ID and optional nickname; tuple deduplication; 500-contact cap |
| PATCH `/v1/contacts/{id}` | Own nickname only; immutable recipient identity |
| DELETE `/v1/contacts/{id}` | Own saved entry; prior payments remain |

Mutations require the native authenticated session, exact Banking Origin and CSRF.
Saving never accepts a payment or grants automation access. Inactive recipients
remain visible but unavailable; final payment validation still uses current state.
OpenAPI documents these concrete bodies, not the unrelated generic command body.
Limit-price input uses the existing JoeSE order endpoint; v1 compatibility remains.

Existing delegated balance/receipt reads and payment requests keep their current
scopes and server-side JoeAuth checks. Proposed full-history, company grants,
transactions, fixed products and subscriptions remain the Appendix A v2 adapter
backlog. Native cookies and arbitrary console commands are not a public bot API.
Implement finite owner-approved company spending authority and fresh subscriber
consent; fixed-price replacement must preserve already-paid service periods.

Banking migration `0011_v101_foundations.sql` and JoeSE migration
`0012_v101_market_foundations.sql` add schema without approving policies, creating
users, issuing funds, canceling live orders or relabeling historical prices.
Legacy accepted debt/deposits and committed trades retain their terms. Bridge
legacy loan exposure once using `v101_credit_exposure`. No fresh seeds on upgrade.

Stage 1 has applied these migrations only to disposable in-memory databases.
Production migration/backups, policy activation, recapitalization, engine cutover,
browser acceptance and a distinct 1.0.1-beta release package remain later work.
The prior beta folder/ZIP is preserved. The separate documentation website remains
outside JoeTrade's scope.
