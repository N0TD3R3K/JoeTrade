# JoeTrade v1.0.1-beta launch guide

Prepared December 1, 2026. The release is built for configuration and deployment; this check did not change Cloudflare, live databases or user balances. J$ is fictional and nonredeemable.

## Release contents

Distribute **`JoeTrade-1.0.1-beta.zip`**, containing one `JoeTrade-1.0.1-beta/` folder. Keep its structure intact. It includes the three production frontend builds, backend source/bundles, shared contracts and runtime governance texts, locked dependency files, migrations, integrations, launch tools, this guide, the update log and runtime license notices. `release-manifest.json` records file hashes; the adjacent ZIP `.sha256` file checks the transfer.

No `node_modules`, credentials, configured account IDs, saved databases, customer transactions, member demo seeds, development reports or backups are bundled. Historical first-beta artifacts remain separate. Configure the received copy **after** transferring it; do not redistribute a copy containing private settings or generated staff SQL.

## Architecture and prerequisites

| Component | Connection |
| --- | --- |
| Banking website + Worker | `https://bank.joe-univer.se` |
| JoeSE website + proxy | `https://stock.joe-univer.se` |
| Console website + proxy | `https://stock-console.joe-univer.se` |
| Exchange API Worker | `EXCHANGE_API` service binding from both proxies |
| Market engine Worker | Private minute cron; same Exchange D1 DB as the API |
| Identity | Existing `https://auth.joe-univer.se` |

This is five Workers and two distinct D1 databases, not three static uploads. The Banking Worker also runs minute jobs for rate changes, loans/deposits, subscriptions and wages. Configure Workers/D1 and the three domain-zone routes in the same Cloudflare account. The main Universe homepage is not a hosting prerequisite. Use Node.js **24+** and npm.

The engine needs its own Banking service credentials. Configuring only the API is insufficient. The launch configurator now connects both to the same trusted settlement service identity and Exchange DB.

## 1. Install and inspect the clean package

From the unzipped folder:

```sh
npm run release:install
npm run release:verify
```

The `beta:*` aliases also work. Verify checks the manifest, production guards and wiring; it is not a live SSO test. Prepared database IDs are placeholders until configuration.

## 2. Register JoeAuth apps and configure IDs

Use separate confidential login identities for Bank, JoeSE members and Console, plus the existing Banking outbound-service and JoeSE settlement-service identities. Record their exact OAuth client IDs and internal app IDs. The login IDs must be distinct.

| Login app | Callback | Lifecycle webhook |
| --- | --- | --- |
| Bank | `https://bank.joe-univer.se/v1/auth/callback` | `https://bank.joe-univer.se/v1/auth/webhook` |
| JoeSE | `https://stock.joe-univer.se/v1/sso/member/callback` | `https://stock.joe-univer.se/v1/sso/member/webhook` |
| Console | `https://stock-console.joe-univer.se/v1/sso/console/callback` | `https://stock-console.joe-univer.se/v1/sso/console/webhook` |

Login uses authorization code, PKCE S256 and `openid profile email`. Outbound service identities need the JoeAuth `app:service` client-credentials permission and the matching trusted IDs on their receiving services. Member delegation is separate from this settlement authority.

Copy `launch/settings.example.json` to `launch/settings.local.json`. Fill the account ID, Bank/Exchange D1 IDs, app IDs and a reviewed administrator roster. **For an upgrade, use the existing production database IDs.** For a new installation, create two new empty databases. Never put secrets in settings.

A roster entry uses a verified immutable JoeAuth subject:

```json
{"subject":"VERIFIED_JOEAUTH_SUBJECT","name":"Administrator name","username":"admin.name","email":"verified@example.org","role":"administrator"}
```

At least one reviewed administrator is needed. Regular active JoeAuth users link automatically and do not need a pre-created roster. Linked staff can also have a personal Banking account; staff authority remains separate. Accounts start at zero until a reviewed once-only J$10,000 opening grant is initialized/assigned in Console.

```sh
npm run release:configure -- --file launch/settings.local.json
npm run release:secrets
```

Configuration writes local Worker IDs and generates private `launch/*-members.local.sql`; it makes no cloud changes. On upgrades, existing identities are preserved: do **not** replay generated member SQL over them. Review any genuinely new staff provisioning separately.

## 3. Supply Worker secrets

Use Cloudflare's dashboard or `wrangler secret put` with each Worker config. No secret is embedded in a frontend.

| Worker config | Required secrets |
| --- | --- |
| `Universe/joe-banking/wrangler.production.jsonc` | `SESSION_SECRET`, `JOEAUTH_CLIENT_SECRET`, `JOEAUTH_WEBHOOK_SECRET`, `JOEAUTH_SERVICE_CLIENT_SECRET`, `ECONOMY_DELIVERY_SECRET` |
| `Universe/joe-stock-exchange/workers/exchange-api/wrangler.jsonc` | `SESSION_SECRET`, `JOEAUTH_CLIENT_SECRET`, `JOEAUTH_CONSOLE_CLIENT_SECRET`, `JOEAUTH_WEBHOOK_SECRET`, `JOEAUTH_CONSOLE_WEBHOOK_SECRET`, `JOEAUTH_SERVICE_CLIENT_SECRET` |
| `Universe/joe-stock-exchange/workers/market-engine/wrangler.jsonc` | `INTERNAL_API_KEY`, **`JOEAUTH_SERVICE_CLIENT_SECRET`** |

The API and engine use the same registered JoeSE settlement-service identity; set its corresponding secret independently on both Workers. Banking's outbound-service secret belongs to its separate service identity. Login and webhook secrets must match their own apps. Generate distinct random session/delivery/engine keys of at least 32 characters; use JoeAuth-issued values for JoeAuth secrets.

## 4. Choose upgrade or first installation

### Existing installation — preserve money and history

Take and verify backups of **both** production databases. Keep a copy of the previously deployed code and runtime settings. Rehearse on copies first. Use a maintenance window and pause the engine cron while applying the coordinated Bank/API upgrade; keep both paused if a financial receipt is pending until it is reconciled.

```sh
npm run release:migrate
```

This applies ordered migrations, not reset seeds. Required latest files are Bank **`0015_stage4_company_payroll.sql`** and Exchange **`0014_v101_release_stability.sql`**. The earlier foundation migrations are required too. Do **not** run `release:bootstrap`, any `db:seed:*` command, reset scripts or the first-beta initialization SQL on existing databases. No balances, rates or accounts are reset by installing this update.

The upgrade rehearsal preserved existing posted accounts and journal lines. This does not replace your backup or validate unexamined manual production edits. Preflight refuses deployment when required release schema is missing.

### Brand-new empty installation only

```sh
npm run release:bootstrap
```

Bootstrap migrates and checks for empty customer/market data before loading clean reference listings and reviewed staff links. It refuses existing data. The compatibility initializer establishes J$100,000 reserve and 1.000% weekly Joe Rate, with new programs inactive. The reviewed Console capital command below brings the proven capital basis to J$500,000. Bootstrap does not issue member opening grants or publish new law.

## 5. Build, preflight and deploy

```sh
npm run release:build
npm run release:verify
npm run release:preflight
npm run release:deploy
```

Build forces JoeAuth/production mode and disables demo login. Preflight checks real configured IDs, required secret **names** and schema; it cannot verify private secret values or external authorization. Deployment updates API, Bank, the two proxies and engine. Resume/verify minute cron triggers after the coordinated update. No `docs.joe-univer.se` service is part of this package.

## 6. Activate programs and cut over the market

After logging into Console with the reviewed administrator:

1. Check `/v1/capabilities` on Bank/stock and Console's engine heartbeat. Confirm both databases and origins are correctly connected.
2. In Joe Bank, review/activate the v1.0.1-beta banking rules. This does not itself issue cash. Existing accepted contracts keep their terms.
3. Review the capital increase. An existing J$100,000 basis adds J$400,000 **once**; previously spent reserve cash is preserved. A J$90,000 actual reserve with that basis becomes J$490,000, not an artificial J$500,000 reset. Repeated operations do not issue more capital.
4. When the New York trading session is closed, after the 22:00 closing minute, review the market-model cutover. The updated engine must report a recent configured Banking connection. Cutover cancels/releases old orders before enabling the v101 matcher; continue its bounded cleanup until complete.
5. Check actual runtime activation, released holds and the next scheduled tick. Official v101 prices change only on settled trades; no counterparty means no new print. Legacy reference quotes/history remain identifiable, not fabricated v101 trades. Reference listings need real funded liquidity; there is no endless issuer replenishment.
6. Initialize reviewed new members' once-only opening grants through Console, respecting any existing grant history. Test a finite company admission, funded order, cancellation and receipt with authorized identities.

Trading is daily 14:00–22:00 New York, with minute eligibility and a closing batch. Stocks use ±20% daily bands, with the first public session exempt. The paid-plan default bounds each invocation to eight fill attempts and stops starting another after 20 seconds. Recovery can span invocations and catches up closing work.

## 7. Company wages and app integrations

My Company now supports private/listed company accounts, payment search, one-time member work income, employee rosters and accepted weekly wages. Employees accept exact terms in Banking Inbox. The payer uses company cash only; insufficient funds leave wages overdue. Ending payroll preserves the current agreed week's payment. Owner/manager compensation retains the independent-review workflow.

Register the active target scopes advertised by Bank's `/v1/delegation-scopes` in JoeAuth. The current v2 specification is `/v2/openapi.json`; existing `/v1/delegated` routes remain supported. Personal read scopes and company field/action scopes are separate. Company apps also need native company grants with expiry and payment limits. A checkout/subscription request never accepts a member's payment by itself.

Use `integrations/joeauth-bank-client.mjs` for the source app's server delegation/PKCE flow and `integrations/company-banking-client.mjs` for scoped company requests. Source apps must bind browser state, PKCE and member sessions themselves. Check JoeAuth's current delegation reference at launch; live compatibility was not certified by the offline release tests.

Fixed-price replacements stop old renewals, preserve paid service and require fresh customer consent. Original-payer refunds and company spending respect available funds, restrictions and app budgets. Reliable entitlement delivery uses the existing signed outbox/ack contract, not a browser assertion that payment succeeded.

## 8. Acceptance and operations

Before inviting members, verify live sign-in/linking for an ordinary identity and staff, CSRF/role separation, once-only grants, member/company payments, weekly employee consent/due receipts, loan/deposit acceptance, rate scheduling, fresh company admission and a matched stock order. Check a quiet tick, halt, canceled order, recovering receipt, full-session chart and direct public `/guide` access. Test desktop and mobile layouts.

Monitor actual D1 `rows_read`/`rows_written`, storage, Worker CPU/errors, overdue wages and recovery backlog. JoeTrade's planning envelope is **25% of shared included D1/KV usage**, leaving room for other Universe sites; it is not a Cloudflare quota reservation. Initial targets are D1 6.25B reads/12.5M writes/1.25GB and KV 2.5M reads/250k writes, deletes and lists each/0.25GB per billing cycle. This feature set adds no KV mirror of money. Review at 80% of the project target or when account-wide projected headroom falls below 30%, whichever comes first. Alerts must be set up by the operator; none were provisioned by packaging.

If Banking is unavailable, preserve the same operation reference and recover forward. Never erase a pending receipt, force-release a versioned tick lock or restore only one service's database after the other committed cash. Isolate the problem, retain both backups and reconcile journal/hold/share receipts before reopening. An old ZIP is a code rollback reference, not permission to run old code against incompatible new schemas.
