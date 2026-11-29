# JoeTrade Beta 1 launch guide

Prepared November 29, 2026. The release is built and prepared for configuration;
the public websites have not been deployed. J$ is fictional and nonredeemable.

## What to send

Compress **only `JoeTrade-Beta-1/`**, preserving its directory structure. The
folder includes source, production builds, shared packages, locked dependencies,
all migrations, clean initial data and the launch tools. It is about 4.3 MB
before compression. Send this guide separately if the deployment owner needs it.
Development notes and historical documents are in `doc/archive/`, outside the
release. The rule TXT files inside the release are required by the websites.

Do not include `.wrangler`, `node_modules`, local databases, `.dev.vars`, private
settings, generated member SQL, credentials or backups in the ZIP. The supplied
folder is clean; configure it **after** transferring it. Keep the original clean
copy if you need to send it again after entering private account information.

## Hosting layout

| Component | Public address or connection |
| --- | --- |
| Banking Worker + website | `https://bank.joe-univer.se` |
| JoeSE website/proxy | `https://stock.joe-univer.se` |
| Console website/proxy | `https://stock-console.joe-univer.se` |
| Exchange API Worker | Internal `EXCHANGE_API` service binding from both proxies |
| Market engine Worker | Private scheduled Worker using the Exchange database |
| Identity | Existing `https://auth.joe-univer.se` |

This is a Workers + D1 application, not three static-only uploads. It uses five
Workers and two distinct D1 databases in the same Cloudflare account. No separate
`stock-api` domain is needed. Banking reaches the protected ownership bridge
through `stock.joe-univer.se/internal/banking/*`; the Exchange API validates its
server identity. A browser cannot gain that authority by knowing the URL.

The deployment owner needs access to Workers deployment, D1 and the domain zone
containing the three subdomains. Custom-domain routes are already specified in
the Worker configurations. Register/deploy these names when ready; the current
configuration does not require the main `joe-univer.se` homepage to be online.

## Prepare Cloudflare and JoeAuth

Use Node.js 24 or newer and an npm installation. In the received beta folder run:

```sh
npm run beta:install
npm run beta:verify
```

Create **two new empty D1 databases**, named `joe-banking` and `joese`, and note
their UUIDs and the Cloudflare account ID. Do not point the beta bootstrap at an
existing live database; the tool refuses to reset one.

Prepare five confidential JoeAuth app identities: Banking login/API target,
JoeSE member login, Console login, Banking's outbound service identity, and
JoeSE's outbound settlement service identity. The three login apps must have
distinct client IDs. Record each generated client ID and internal app ID; if
Banking has an app slug, record it too. The internal app ID used in webhooks is
different from its OAuth client ID.

| App | Exact callback | Lifecycle webhook |
| --- | --- | --- |
| Banking | `https://bank.joe-univer.se/v1/auth/callback` | `https://bank.joe-univer.se/v1/auth/webhook` |
| JoeSE | `https://stock.joe-univer.se/v1/sso/member/callback` | `https://stock.joe-univer.se/v1/sso/member/webhook` |
| Console | `https://stock-console.joe-univer.se/v1/sso/console/callback` | `https://stock-console.joe-univer.se/v1/sso/console/webhook` |

The login apps use `openid profile email`, authorization code flow and PKCE S256.
The two server identities need JoeAuth's `app:service` client-credentials scope.
Banking and Exchange check the exact trusted client/app IDs for settlement and
ownership operations. New cross-app member delegation is a separate permission.

Copy `launch/settings.example.json` to `launch/settings.local.json`. Fill in
Cloudflare IDs, all app identifiers and a reviewed staff `members` list. Do not put
secrets in this file. Each member record has this shape:

```json
{
  "subject": "THE_VERIFIED_IMMUTABLE_JOEAUTH_USER_ID",
  "name": "Member display name",
  "username": "member.username",
  "email": "verified-address@example.org",
  "role": "member"
}
```

Regular users now join automatically after verified JoeAuth sign-in to Banking or JoeSE; they do not need an invitation or pre-created membership. Accounts are linked by immutable JoeAuth subject and start at zero balance.

The initial roster is required only to establish staff access. Roles are `member`, `operator` or `administrator`; optionally pre-provisioned member records remain supported. At least one reviewed
`administrator` is required for Console administration. Use actual verified JoeAuth subject IDs, never an
email address as the identity key. Members receive separate zero-balance bank
accounts and linked Exchange identities. Staff receive the appropriate linked
staff role, not a trading balance. No usable password or demo operator is added.
An identity has one product role; use an appropriate separate member identity
when testing trading as staff. No new scoped governance grants are inferred.

```sh
npm run beta:configure -- --file launch/settings.local.json
npm run beta:secrets
```

Configuration writes the same database and identity connections into all five
Workers and generates private member-link SQL. It performs no cloud mutation.

## Supply secrets

Use interactive `wrangler secret put`, Cloudflare's dashboard, or your approved
secret-management process. Never paste secrets into source, screenshots, URLs or
the release ZIP. `beta:secrets` lists the required names. The configurations are:

| Worker | Config file |
| --- | --- |
| Banking | `Universe/joe-banking/wrangler.production.jsonc` |
| Exchange API | `Universe/joe-stock-exchange/workers/exchange-api/wrangler.jsonc` |
| Engine | `Universe/joe-stock-exchange/workers/market-engine/wrangler.jsonc` |

Example, from the Banking project directory, after installing dependencies:

```sh
npx wrangler secret put SESSION_SECRET --config wrangler.production.jsonc
```

Banking requires `SESSION_SECRET`, `JOEAUTH_CLIENT_SECRET`,
`JOEAUTH_WEBHOOK_SECRET`, `JOEAUTH_SERVICE_CLIENT_SECRET` and
`ECONOMY_DELIVERY_SECRET`. Its service secret belongs to **Banking's outbound
service app**. Its regular client secret belongs to **the Banking login/target app**.

Exchange API requires `SESSION_SECRET`, `JOEAUTH_CLIENT_SECRET`,
`JOEAUTH_CONSOLE_CLIENT_SECRET`, `JOEAUTH_WEBHOOK_SECRET`,
`JOEAUTH_CONSOLE_WEBHOOK_SECRET` and `JOEAUTH_SERVICE_CLIENT_SECRET`.
Those correspond to the member app, Console app, their lifecycle webhooks and
**JoeSE's outbound settlement app**. The engine requires `INTERNAL_API_KEY`.

Generate distinct random application secrets of at least 32 characters for the
two session secrets, delivery-signing secret and engine key. Use the exact
JoeAuth-issued client/webhook secrets for their corresponding registrations.
The stock and console proxies need no client secrets; they use service bindings.

## Enable Banking Token Distribution

JoeAuth now calls this **Cross-App Delegated Authorization**. Its old wiki
redirects to [the current documentation repository](https://github.com/Histar4522/joe-auth-wiki).
Follow its [Cross-App Delegation reference](https://github.com/Histar4522/joe-auth-wiki/blob/main/Cross-App-Delegation.md).

In the Banking app's JoeAuth developer configuration, enable the `delegation`
allowed scope / public target delegation, choose the permitted source blacklist,
and register these active target scopes:

| Scope | Member authorization |
| --- | --- |
| `bank:balance:read` | Read the member's own balance, including held/available J$ |
| `bank:receipts:read` | Read the member's own company/bank payment receipts |
| `bank:payments:request` | Find public business receivers and prepare a fixed checkout |

Other confidential services enable `request_delegation` and obtain the member's
consent through `/authorize/delegate`, using PKCE S256 and a browser-bound state
in **their own** callback flow. `integrations/joeauth-bank-client.mjs` provides
server-side URL/exchange/refresh/Banking request helpers. The source service must
store and verify its own state, PKCE verifier and member-session binding; the
helper deliberately does not create that application's session storage.

Banking validates EdDSA signature/key, issuer, target client/registered slug,
dedicated token type, subject, source actor, scopes and expiry. It also calls
JoeAuth delegation introspection on every delegated request, checking current
revocation/user/target/blacklist state. Revocation or an unavailable authorization
check does not grant access. Web sign-in automatically creates a linked Banking membership. Existing suspensions and account restrictions remain enforced.

Available server endpoints under `https://bank.joe-univer.se/v1/delegated`:

- `GET /balance` and `GET /receipts`, with their respective read scopes.
- `GET /receivers?query=...`, using `bank:payments:request`.
- `POST /payment-requests`, using `bank:payments:request` and a stable
  `Idempotency-Key`. Body: `receivingId`, integer `amountCents`, `description`,
  optional `reference` (required for a manual bank payment).
- `GET /payment-requests/:id`, available only to the original member/source app.

A payment request returns a ten-minute Bank-hosted checkout URL. It moves no
money. The intended member signs into Banking, reviews the source app, receiving
account, amount and purpose, then explicitly confirms. A request cannot be paid
twice or changed into owner funding. Polling shows a paid receipt and refund state.
Delegated tokens cannot call native browser commands, staff operations or the
trusted Exchange settlement bridge. Read-only access is limited to granted scopes.
Bank manual receipts still require staff reconciliation; they do not automatically
repay a loan, tax bill or subscription.

## Initialize, build and deploy

From the beta folder:

```sh
npm run beta:bootstrap
npm run beta:build
npm run beta:preflight
npm run beta:deploy
```

These commands are for the deployment owner to run when launch is authorized.
`bootstrap` applies all migrations to the configured NEW cloud databases,
verifies that no member/market activity exists, initializes the clean beta
reserve/reference market and imports the reviewed identity links. It is not a
production-reset or upgrade command and must not be rerun against a used database.
Use attributed migration/repair procedures for subsequent releases.

`build` produces production assets and dry-runs all five Workers. `preflight`
checks configuration and the presence of required Worker secret names; it cannot
prove that supplied JoeAuth secrets are correct. `deploy` verifies release files,
checks beta initialization and deploys API, Banking, both website proxies and
then the engine. No live deployment was performed during release preparation.

Initial production data has J$100,000 bank reserves, a 1.000% weekly rate, the
12 reference listings and issuer inventory, no customer trades, no newly created
companies and no test identities. New members automatically registered through JoeAuth sign-in start with zero cash.
Opening grants, loan products/budgets, new fiscal programs and JUTL/JUEP approval
are not enabled by software installation. If members should receive the existing
planned J$10,000 opening grant, explicitly review/approve that banking policy and
eligibility before issuing grants through Console. A zero-balance member cannot
trade until legitimately funded; the reserve is not an automatic faucet.

Prices tick every minute from 14:00 through the single 22:00 closing tick in
`America/New_York`, every calendar day. Order entry is open at 14:00 and closes
at 22:00; a database lock protects an active update. Daylight saving is automatic.
Daily open/high/low reset once per session; closing/delisting checks run once a
day. Hourly and daily price caps remain cumulative. Drift/noise and demand have
been scaled for minute updates, and ordinary news decay uses minute ticks.
One-minute updates increase storage/operation volume; monitor actual beta usage.

## Before inviting members

Verify TLS and all three domains; test real JoeAuth login/callbacks and lifecycle
suspension/revocation for member and staff apps. Confirm that the wrong role or
unlinked identity cannot enter. Test the two trusted server connections, member
balances, held-fund protection, company payment links, delegated consent and
revocation, wrong-target denial and an original-payer refund. Watch an eligible
minute tick and a scheduled rate operation; confirm the background heartbeat.
Keep new programs disabled until their required policy decisions are approved.

Use scheduled D1 backups and retain a known-good deployment for recovery. After
live payments, restore the two services consistently and use reviewed forward
repairs; never replace one used database independently with an old test snapshot.

The preparation environment passed local tests, production builds and deployment
dry runs. Real Cloudflare IDs/secret values, JoeAuth app configuration and hosted
end-to-end sign-in cannot be validated until supplied by the deployment owner.
