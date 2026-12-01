# JoeTrade v1.0.1-beta

This beta brings Joe Banking, JoeSE and the Operations Console together through JoeAuth, with company operations and a market driven by funded member orders.

- **Banking:** member/company loans, funded deposits, saved recipients and shared account balances.
- **Companies:** private accounts, service payments, company-to-company transfers, employee rosters and automatic weekly wages.
- **Public listings:** finite public offerings with retained company identity and the fixed capital lock.
- **JoeSE:** minute limit-order matching, real-trade candlesticks, daily stock limits and separate indicative estimates.
- **Integrations and help:** scoped company APIs, fixed subscription consent/refunds and the updated public v1.0.1-beta member guide.

This release also improves settlement recovery, service authentication and launch configuration. **93 focused checks passed**, along with typechecks, production builds and Worker dry runs.

**Release assets:** `JoeTrade-1.0.1-beta.zip` and `JoeTrade-1.0.1-beta.zip.sha256`. Unzip the single release folder and read `LAUNCH_GUIDE.md` and `UPDATE_LOG.md` before deployment.

**Upgrading:** back up both databases, apply the complete migration chains, and use the reviewed activation/cutover controls. Do not bootstrap or reset existing data. Live provider configuration and smoke testing remain required.

J$ and all assets are fictional and nonredeemable.
