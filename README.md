# JoeTrade

JoeTrade connects Joe Banking, JoeSE and the Operations Console through JoeAuth.
J$ is fictional, nonredeemable currency with no real-world value.

Development targets **1.0.1-beta**. Stage 2 implements funded loans and deposits,
private-company public admission, minute limit-order settlement, real-trade
candles, scoped company APIs and fixed billing consent. The Console exposes
reviewed activation and cutover controls. Migrations preserve the existing
legacy mode until those controls are deliberately used.

Read the **[three-stage plan](doc/JOETRADE_NEXT_FIX_AND_API_PLAN_2026-11-30.txt)**,
**[Stage 2 report and Stage 3 handoff](doc/STAGE_2_1.0.1-beta_REPORT_AND_STAGE_3_HANDOFF.txt)**,
**[Banking API v2 guide](doc/V101_BANKING_API_V2.md)** and
**[shared Paid-plan usage budget](doc/V101_USAGE_BUDGET.txt)**.
`npm run test:stage2` runs the focused suite using unseeded in-memory databases.
No new migrations, capitalization or cutover have been executed against saved
local or cloud data. No local sites or Alice/Bob preview accounts were started.
`/v1/capabilities` reports installed features and actual runtime activation.
The [Stage 1 report](doc/STAGE_1_1.0.1-beta_REPORT_AND_STAGE_2_HANDOFF.txt) remains historical.

The portable first beta is in **[JoeTrade-Beta-1](JoeTrade-Beta-1/)**. Compress that
folder to distribute that earlier release; it has not been refreshed for 1.0.1-beta.
It includes the three built websites, backend
workers, shared code, database migrations, clean initial seeds, locked dependency
files and launch tools. It contains no local databases, credentials or seeded demo
identities. Its production domains are:

| Website | Address |
| --- | --- |
| Banking | https://bank.joe-univer.se |
| JoeSE | https://stock.joe-univer.se |
| Console | https://stock-console.joe-univer.se |

Prices tick once per minute during the 2–10 PM New York session, including the
single 10 PM closing tick. Trading closes at 10 PM. JoeAuth delegation supports
scoped balance/receipt reads and member-confirmed payment requests.

Read **[the beta launch guide](doc/BETA_1_LAUNCH_GUIDE.md)** before deploying.
Cloudflare IDs, JoeAuth registrations/secrets and reviewed member/admin identities
must be supplied by the deployment owner. Regular users automatically become linked members when signing in with JoeAuth; only staff access needs explicit provisioning. No cloud deployment has been performed.

The **[release report](doc/BETA_1_RELEASE_REPORT.txt)** records validation, the
requested data reset and remaining launch setup. Historical plans and handoffs
are preserved in **[doc/archive](doc/archive/)**. The three rule TXT files under
`Universe/shared/governance/` remain in the runtime source because the websites
display them. The `doc` folder is outside the beta release.

The original development source remains under `Universe/`. Historical data-reset
details belong to the beta release report. Stages 1 and 2 preserve existing saved
databases and create no preview accounts. The beta package uses production
settings with local demo access disabled and no test member seed.
`npm run dev:all` and `npm run stop:local` still control the development preview;
these are separate from the beta launch tools.
