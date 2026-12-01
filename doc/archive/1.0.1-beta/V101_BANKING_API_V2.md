# Joe Banking API v2 — 1.0.1-beta

Stage 2 source implementation; production rollout and live JoeAuth registration remain Stage 3. The specification is served at `https://bank.joe-univer.se/v2/openapi.json` after deployment. All J$ are fictional and nonredeemable. This is repository documentation; no docs website is planned here.

Use a server-side JoeAuth **delegated** token targeting Joe Banking. Ordinary OAuth access tokens, app tokens, browser requests carrying `Origin`, and trusted JoeSE service credentials are separate interfaces. Banking checks the signed issuer, audience, type, expiry and scope, then rechecks live revocation. Open Banking once to link the authorizing JoeAuth account. Existing connected v1 integrations continue to use their existing routes.

The owner or manager must also open **My Company → Company app permissions** and approve the source app's exact JoeAuth client ID, company, fields/actions and expiry. Payment permission needs a single-payment maximum and a New York daily budget. Grants last at most 90 days. Revoke before changing terms. Losing current management authority stops the app's access; owning ordinary market shares does not confer management authority. A customer mandate separately authorizes each fixed subscription. A manager grant cannot replace that consent.

| Interface | Scope | Behavior |
| --- | --- | --- |
| `GET /v2/me`, `/me/accounts`, `/me/subscriptions` | `bank:account:read` | Own linked profile, balances, savings, personal debt and subscriptions |
| `GET /v2/me/transactions[/{id}]` | `bank:transactions:read` | Own ledger history, 50 per page, opaque `before`/`nextCursor` |
| `GET /v2/me/companies` | `bank:companies:read` | Managed company identities, up to 100 |
| `POST /v2/me/subscriptions/{id}/cancel` | `bank:subscriptions:cancel` | Stop own future charges, retain paid service |
| `GET /v2/receivers?query=…`; `POST /v2/payment-requests`; `GET /v2/payment-requests/{id}` | `bank:payments:request` | Public receiver lookup, fixed confirmation requests and own request status; creating a request never pays |
| `GET/PATCH /v2/companies/{companyId}` | `bank:company:profile:read` / `profile:write` | Whitelisted profile; write changes only public description |
| `GET …/accounts` | `bank:company:accounts:read` | Posted/held/committed cash and spendable amount |
| `GET …/transactions[/{id}]` | `bank:company:transactions:read` | Company ledger history, 50 per page and exact private lookup |
| `POST …/transfers` | `bank:company:pay` | Spend only company cash within the native grant and current restrictions |
| `GET …/transfers[/{id}]` | `bank:company:transactions:read` | This app's transfer receipts; list is latest 50 |
| `GET/POST …/products` | `bank:company:products:manage` | Immutable fixed purchase/subscription versions for an approved company service; list is latest 100 |
| `POST …/checkouts`; `GET …/checkouts/{id}` | `bank:company:products:manage` | Durable one-hour native confirmation link; own app status and original ledger receipt |
| `POST …/products/{id}/replace` | `bank:company:products:manage` | Stop old renewals, preserve paid-through service, send replacement notices, require new consent |
| `GET/POST …/subscriptions` | `bank:company:subscriptions:manage` | Latest 100 accepted subscriptions; POST requests native acceptance of a fixed product and never charges now |
| `POST …/subscriptions/{id}/cancel` | `bank:company:subscriptions:manage` | Merchant stops future billing, notifies the customer and preserves paid-through service |
| `POST …/checkouts/{id}/cancel` | `bank:company:products:manage` | Cancel only this app's unpaid checkout |
| `POST …/payments/{id}/refunds`; `GET …/refunds/{id}` | `bank:company:pay` / `transactions:read` | Full original-payer service refund within payment budgets; blocked refunds use native review |
| `POST …/subscriptions/{id}/collect` | `bank:company:subscriptions:manage` | Empty body: collect only the due period under the customer's existing mandate |
| `GET …/events`, `…/receipts` | `bank:company:events:read` | Latest 50 company service events/entitlement receipts |

Company rows require both the JoeAuth scope above and the native company grant. Scopes in the table abbreviated after a slash retain the `bank:company:` prefix. Personal and company **ledger histories** are fully pageable; the bounded management lists and recent event views are not exhaustive streams. For reliable service delivery use the existing signed outbox/callback receipt and acknowledgement contract. Verify event IDs and original bank receipts before granting service; an acknowledgement cannot authorize a charge.

All replies use `{data: …}` or `{error: {code, message}}`. Money is integer cents, rates are parts per million of a weekly rate, and timestamps are Unix seconds unless specified. Send `Authorization: Bearer …` and JSON. Each write needs a persisted `Idempotency-Key` of 8–128 letters, numbers, `_` or `-`. Keep the **same key and body** across a timeout, lost reply or retry. Changing a key can create a second legitimate operation. Changed-body reuse is rejected. A cursor is opaque and scoped again on every page.

Examples of request bodies:

```json
{"recipient":{"type":"company","id":"123"},"amountCents":1200,"description":"Delivered service invoice","reference":"invoice-2026-01"}
```

For company/bank recipients `id` is the stable receiving-directory ID, not a company name, handle or account number; resolve those through receiver lookup first. Member recipients use the stable linked Banking member ID. A bank fallback payment needs a reference, stays protected pending manual review and does not automatically pay a loan, tax, invoice or subscription. An operator can return an unresolved company-app bank payment to its original company.

```json
{"serviceId":"approved-service-id","title":"Weekly access","terms":"J$10 every seven calendar days until canceled","kind":"subscription","amountCents":1000,"intervalDays":7}
```

Create the checkout/subscription request with `{"productId":"returned-product-id"}`. Redirect the member to its returned Banking URL. Opening the link or creating a request has **no debit**. The member must sign in and approve exact terms in Banking; the one-time checkout is then consumed atomically with payment. Renewal uses immutable accepted terms, due time and a unique subscription-period key. `/collect` rejects amount or payer overrides. Replacing a product does not migrate customers automatically or erase paid service.

The importable [server client example](../scripts/examples/company-banking-client.mjs) makes no requests at import. Supply `getDelegatedToken` from your JoeAuth server integration; it must return a current delegated token for Banking with the approved scopes. Token distribution's live registration/consent compatibility still needs verification against the deployed JoeAuth version during Stage 3. Never place a token, service secret or target client secret in a frontend bundle.

Handle `400` invalid input, `401` expired/revoked delegation, `403` scope/grant/current-authority denial, `404` unavailable private resource, `409` changed terms/state/funds/budget conflict, `423` restrictions and `429` rate limiting. `503` or a network timeout can leave a durable operation awaiting reconciliation; retain its original operation key and inspect the relevant receipt. The current per-member/source-client API limit is 60 requests per minute. A grant's daily spend is still constrained by actual cash and all protected obligations, even if its nominal budget is higher.

Company transfers post atomically and have no unsettled cancellation window. A canceled unpaid checkout creates no refund. Full service refunds return only the original posted amount to the original payer, count against the app's single/day payment budget, and cannot change destination or amount. If the original payer, funding or restriction makes payment unavailable, the app creates no future automatic debit; use native company review to preserve an owed refund. Partial refunds are not offered.
