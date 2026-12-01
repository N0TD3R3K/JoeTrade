# JoeTrade v1.0.1-beta update log

Prepared December 1, 2026. Source and production artifacts are packaged; external configuration, live smoke testing and deployment remain operator steps.

## Member and company features

- Shared JoeAuth membership across Banking and JoeSE, saved recipients and searchable company handles/account numbers.
- Member/company loan applications, funded offers, repayment schedules, 24-hour grace and a single capped late fee.
- Protected demand/fixed deposits with funded interest, maturity and early redemption.
- J$500,000 reviewed capital target and separate J$20,000/J$30,000 lending pools.
- Private company accounts, member purchases, direct company payments and sponsorship/service receipts.
- Employee rosters, individual weekly wages, employee consent, company-funded automatic payment and overdue recovery.
- Finite public offerings with the exact J$1,000 capital lock and retained company identity/obligations.
- Scoped company APIs, native app grants, fixed subscriptions, cancellation, price replacement and original-payer refunds.
- Public JoeSE guide updated to **v1.0.1-beta**, including wages, transfers, circulation, loans/deposits, order matching, indicative randomness, company admission, community and governance.

## Market and release stability

- Minute-eligible funded limit orders with common execution prices and price/time priority.
- Real-trade OHLC/volume, long-term ranges, quiet carried bars, ETags and separate indicative estimates.
- ±20% stock daily bands, first-session exemption, halt cancellations and closing-session recovery.
- Fixed a global-lock recovery failure when a listing was disabled after Banking committed cash or while fills remained planned. Saved committed fills now recover and inactive remainders release safely.
- Prevented large legacy restriction lists exceeding D1's bound-parameter limit during the upgrade window.
- Invalid/revoked service token metadata no longer poisons the token cache; retries retain their original financial reference.
- Launch tools now configure and preflight the engine's Banking identity/secret and required migration schema. Configured staff get linked personal accounts too.
- Paid-plan work stays bounded. JoeTrade's shared D1/KV project target is 25%, not the entire account allowance.

## Verification and distribution

**93 focused checks passed** (59 Banking, 32 exchange and 2 launch/guide checks). The release check covers isolated Banking/market integration and failure recovery, fresh/upgrade migration rehearsals, launch configuration and rendering all 14 public guide chapters. Typechecks, frontend builds and Worker dry runs are required before packaging. The final check record and measured limits are preserved in [the archived release check](https://github.com/N0TD3R3K/JoeTrade/blob/main/doc/archive/1.0.1-beta/FINAL_RELEASE_CHECK.txt).

Download/transfer the prepared `JoeTrade-1.0.1-beta.zip` with its SHA-256 file. Keep the entire single release folder intact. Follow [the launch guide](LAUNCH_GUIDE.md); never bootstrap or seed an upgrade. Historical design notes, API notes, reports, tick explanation and prior release documents are in [archive/1.0.1-beta](https://github.com/N0TD3R3K/JoeTrade/tree/main/doc/archive/1.0.1-beta). Earlier archives and first-beta artifacts are preserved.

Pending launch checks: live JoeAuth consent/target configuration, actual shared Cloudflare billing/CPU measurements, secret values, domain routing and operator/member acceptance. Packaging does not perform these actions.
