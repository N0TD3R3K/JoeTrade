# JoeTrade

JoeTrade connects Joe Banking, JoeSE and the Operations Console through JoeAuth.
J$ is fictional, nonredeemable currency with no real-world value.

The portable first beta is in **[JoeTrade-Beta-1](JoeTrade-Beta-1/)**. Compress that
folder to distribute the release. It includes the three built websites, backend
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

The original development source remains under `Universe/`. Its local test data
has been reset to a clean baseline: two synthetic members, no created companies
or customer activity, J$100,000 reserves and a 1.000% weekly rate. The beta package
uses production settings with local demo access disabled and no test member seed.
`npm run dev:all` and `npm run stop:local` still control the development preview;
these are separate from the beta launch tools.
