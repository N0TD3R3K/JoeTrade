# Private companies and receiving payments

Implemented November 28, 2026 for the fictional J$ economy. This extends Banking
without creating a JoeSE listing or changing approved monetary policy.

## Create and manage a private company

Open **Joe Banking → My Company → Create a private company**. Supply a distinct
name, a public handle and a description. Confirm creation of a separate account.
The creator is its owner and manager. The company starts with zero cash, no
shares and no locked founding capital. There is no automatic fee or grant.

Banking assigns a permanent receiving number such as `JBC-0000000002`. This is
a public address for the existing company operating ledger account, not a second
wallet or an extra balance. Existing registered listed companies receive numbers
too. The bank's receiving address is `JBB-0000000001`. Never reuse or edit these
identifiers; the member must confirm the returned recipient name before paying.

Private accounts use Banking's own verified manager records. Their reports,
customer receipts and links do not depend on JoeSE availability. An outage shows
a warning for listed-company reports while native private accounts remain usable.
Public search exposes company identity, description and routing information;
only authorized managers see private finances or customer records. An ordinary
market investment grants no manager access. Private companies have no stock
statistics, JoeSE Posts eligibility, publicly traded shares or supported acquisition
workflow. Converting one to a listing requires a separate ownership/formation
design; the system does not silently create a second listed account.

## Three customer payment entry points

1. In **Banking → Transaction**, search the company's name or `@handle`, or enter
   its full JBC number. Select the correct result, enter an amount, service purpose
   and optional invoice/order reference, then review and confirm.
2. A manager creates a fixed-price service link in **My Company → Receiving
   account & payment links**, including service/delivery/refund terms and an
   optional expiry. Share the generated `/pay/<token>` URL. The page shows public
   service details before sign-in; JoeAuth returns to that exact payment page.
   Opening it does not pay. The customer reviews and authorizes the payment.
3. JoeSE's **New transaction** dialog links to Banking for company/bank payments.
   Its existing member wire flow remains receiver-approved and separate.

Direct company purchases post immediately from the signed-in member to company
cash; there is no separate wire acceptance. A link has a fixed price and immutable
terms, can be disabled by its manager, and can be reused for separate intentional
purchases. Every payment needs fresh explicit confirmation. It is not an automatic
renewal, recurring subscription, payment request or external-app access token.
Existing external merchant integrations and recurring plans still require their
existing service-app/operator approvals.

The preview binds payer, receiving number/name, amount, purpose, reference, kind
and link terms to a hash. Confirmation rechecks availability and exact terms.
Signed-in sessions, live identity checks, exact origin, CSRF and stable request
references protect writes. Atomic revision checks and database ledger guards
protect against double spending and repeated delivery. A deliberate second
purchase uses **Make another payment**; a retry retains its operation reference.
Payers see their receipts in Transaction; managers see company receipts in My
Company. Receipts also reference the same posted ledger used by account history.

## Company cash and work

Customer service payments transfer **P → C** and count as actual company revenue.
An owner can instead choose **Add personal operating funds** to transfer their
existing personal cash into their private company. That transfers **P → C** too,
but is an owner contribution, not revenue, wages, a share purchase or new currency.
Only the private owner can use this contribution action. Contributions are not
customer purchases and cannot be reclaimed through the customer refund button.
This adds no automatic personal withdrawal, dividend or liquidation entitlement.

Private companies use the existing employee revenue allocation, service,
work-agreement and B2B controls. Fixed capital-funded wages can use verified owner
contributions, subject to actual cash, the effective policy's cap, independent
review and the employee's acceptance. B2B services retain contract consent,
delivery and accepted invoices. Unapproved programs stay disabled. Accepted
wages, invoices, refunds and restrictions still protect company cash.

For a customer purchase, the manager may authorize a **full original-payer
refund** once. It returns company cash to the original member account and reverses
that sale's recognized revenue in its original period. The original receipt is
immutable. Underfunding, unavailable payees or restrictions leave a visible pending
claim and company commitment. Fund or resolve the block and retry that original
refund; the system neither overdraws nor invents money. Attributed restitution
requires recovery review to prevent compensation twice.

## Fallback payments directly to the bank

Use **Banking → Transaction → Pay Joe Banking**, or enter its JBB receiving
number. Provide the original loan, tax, service or support reference and keep the
receipt. This transfers **P → R** and protects that entire receipt for manual
review. It does not mint currency or count as collected tax, interest, profit or
spendable fiscal headroom. Other reserve spending cannot consume protected receipts.

In **Console → Joe Bank → Direct payments to Joe Banking**, staff can inspect
the payer, amount, purpose, reference, refund state and protected total. They may
append a reconciliation note or issue a full original-payer refund. Notes are
immutable history and do not release the reservation. Refund settlement releases
only that receipt's reservation atomically with the actual balanced return.

**This fallback does not automatically settle a loan or bill, change a due date,
stop accrual or pay a subscription.** Do not also use the normal product before
staff reconcile the receipt and check existing payment history. This delivery
does not add an operator shortcut for assigning arbitrary manual receipts to
debts; use a reviewed product-specific repair, or return the receipt before the
member retries the normal flow. Neither a note nor an outage can mark an unpaid
contract paid. No routing system can process payments while Banking itself is down.

## API and storage

See `/v1/openapi.json`. Public link details use `GET /v1/payment-links/:token`.
The remaining routes require a Banking session:

| Endpoint under `/v1/economy` | Result |
| --- | --- |
| `GET /company-workspace` | Authorized private/listed reports and a JoeSE outage warning |
| `GET /receiving/lookup?query=…` | Up to eight public business recipient matches |
| `GET /receiving/me` | Own payment receipts and the bank's public receiving address |
| `GET /receiving/companies/:id` | Manager-only company receipts and link controls |
| `POST /receiving/preview` | Pure exact-terms preview; requires origin and CSRF |
| `GET /receiving/bank-incoming` | Operator-only bank manual receipts and review history |

`POST /v1/economy/commands` dispatches `private.create`, `paylink.create`,
`paylink.disable`, `direct.pay`, `direct.refund` and operator-only
`direct.bank_review`. Direct payment confirmation includes `consent:true` and the
preview's exact `termsHash`. The actor always comes from the verified session.
The Console proxy obtains its staff actor from its verified identity connection.

Migration **0008_private_companies_receiving.sql** adds routing, immutable payment
links and receipts, original-payer refund claims, bank review history, reserve
protection, private owner metadata and safe OAuth return paths. It backfills only
routing metadata for registered companies. It does not change old balances,
journals, holdings, orders, policies, rate operations, approvals or locked capital.
Native private IDs are reserved `private_<operation-id>` Banking identifiers;
they do not refer to an actual JoeSE asset.

Stop the owned local preview, take paired consistent Banking/Exchange backups,
apply migration 0008 without reseeding, compare original rows and reconcile.
Existing Stage 2 migrations must already be applied. Never remove receipt tables
to roll back after new payments; back up and use an attributed forward repair.
Remote deployment, live JoeAuth registration and production migration remain
separate work.
