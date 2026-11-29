# Automatic JoeAuth membership

Verified JoeAuth sign-in now automatically creates a regular member account and
links JoeSE to the same Banking identity. Users need no invitation, manually
created membership or separate Banking registration. Existing linked accounts
are reused; new accounts start with zero cash under the existing funding rules.

Console staff roles remain explicitly assigned. Existing suspensions, account
restrictions and protection against linking somebody else's account by email
remain enforced.

Updated development source, `JoeTrade-Beta-1/` and the local `release-beta-1.zip`.
The earlier ZIP is backed up under `.wrangler/backups/`. Replace the GitHub ZIP
with the updated file when publishing. For an existing deployment, update the
Banking Worker before the Exchange API Worker. No database migration or reset is
needed, and saved balances/market data were not changed.

Validation: 206 tests passed (Banking 142, Exchange 64), both type-check suites
passed, both affected Workers passed production build dry runs, and release
manifest/ZIP integrity checks passed. Tests include first and repeated sign-in,
cross-service identity linking, concurrent registration, unchanged cash,
restricted accounts and denial of Console access to ordinary members.
