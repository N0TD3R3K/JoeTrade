# JoeTrade

JoeTrade v1.0.1-beta connects Joe Banking, JoeSE and the Operations Console through JoeAuth. J$ is fictional and nonredeemable.

The release includes funded loans and deposits, private company accounts and payments, employee rosters and weekly wages, finite public offerings, minute limit-order trading, real-trade charts and scoped company APIs. The public JoeSE member guide explains the current rules and workflows.

- [Launch guide](doc/LAUNCH_GUIDE.md): existing-data upgrades, first installation, identities, secrets and reviewed activation.
- [Update log](doc/UPDATE_LOG.md): features, stability fixes and verification limits.
- [Development archive](doc/archive/1.0.1-beta/): plans, API notes, tick explanation and stage reports.
- [Prepared release folder](JoeTrade-1.0.1-beta/) and [ZIP](JoeTrade-1.0.1-beta.zip), with [SHA-256](JoeTrade-1.0.1-beta.zip.sha256).
- [GitHub release notes](GITHUB_RELEASE_1.0.1-beta.md).

| Website | Address |
| --- | --- |
| Banking | https://bank.joe-univer.se |
| JoeSE | https://stock.joe-univer.se |
| Console | https://stock-console.joe-univer.se |

Source is in `Universe/`. `npm run test:release` runs isolated financial, recovery, migration and packaging/guide checks without demo seeds or saved databases. Use each project's typecheck/build scripts for compile verification. `npm run release:package` prepares a new folder and ZIP after production builds (Python 3 is required for archive creation); it refuses to overwrite an existing artifact.

No production deployment or balance reset is performed by packaging. New banking programs and the minute matcher require reviewed activation/cutover. The deployment owner supplies real Cloudflare IDs and JoeAuth secrets. JoeTrade's engineering target is 25% of shared D1/KV included usage; actual account consumption and headroom need monitoring.

`JoeTrade-Beta-1/` and `release-beta-1.zip` remain historical first-beta artifacts. Do not use bootstrap/reset seeds to upgrade existing databases. Runtime governance TXT files stay with the source because the websites display them; other development documents are archived outside the portable release.
