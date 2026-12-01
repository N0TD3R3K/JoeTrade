# JoeAuth membership and Console opening balances

Updated November 29, 2026. This replaces the earlier membership-only update instructions.

## Cause and correction

The previous onboarding change missed existing staff accounts. Banking still
required the exclusive `member` role to load personal balances, and staff created
by the launch roster had no personal accounts. Related transfer and settlement
checks also excluded staff. JoeSE likewise rejected staff on its member surface.

A verified JoeAuth identity now has personal membership alongside its separately
assigned staff authority. Existing staff roles are preserved. Banking repairs
missing transaction and savings accounts at zero, including for an existing
session. Account creation and signing in do not issue money. Unlinked system
operators remain separate. Ordinary sign-ins cannot gain Console authority;
identity verification, account suspensions, freezes and financial restrictions
remain enforced. Personal staff cash is counted in member currency totals.

Banking also shows a load failure instead of indefinitely saying the account is
loading when an API request fails.

## Assign a new member's J$10,000

Open **Console → Joe Bank → New member opening balances**.

1. The member first signs in through JoeAuth on Banking or JoeSE. They appear in
   the roster automatically; no invite or separately approved membership is needed.
2. If opening grants are disabled, choose **Enable J$10,000 opening grants** and
   approve the displayed policy revision. Only that policy flag changes. Resolve
   pending rate operations and unexpired loan offers before changing the policy,
   so their approved policy references are preserved.
3. Choose **Initialize J$10,000** beside a ready new account and confirm the member.
   The amount is fixed on the server. The member receives disposable currency
   from issuance; the bank's reserve is unchanged.
4. The roster changes to **Opening balance recorded** and removes the button.
   The unique JoeAuth identity, grant record, ledger and operation history prevent
   duplicate issuance, including retries and competing requests.

Accounts with previous financial activity require the existing **Member
eligibility & opening grant review** under **Bank policy configuration**. Reconcile
a proven old opening grant rather than issue another J$10,000. Initialization
does not top up spent balances, reactivate suspended accounts, or reset savings.

## Update an existing deployment

The development source, portable `JoeTrade-Beta-1` folder and local
`release-beta-1.zip` contain this fix. Re-upload the new ZIP to GitHub if sharing
the release. No live deployment was changed during this work.

Preserve your real Cloudflare account, Worker names, D1 IDs, JoeAuth configuration,
secrets and existing databases when applying the updated files. In your configured
release folder, apply migrations before deploying:

```sh
npm run beta:migrate
npm run beta:build
npm run beta:verify
npm run beta:deploy
```

The new Banking migration is
`Universe/joe-banking/database/migrations/0010_staff_personal_membership.sql`.
It updates six transfer/settlement guards and creates missing zero-balance
personal accounts for linked staff. It preserves all balances, transaction and
grant history. There is no new Exchange migration in this patch. Deploy Banking
and Exchange API together with the updated Console and stock frontend; the
launcher handles this order. **Do not run `beta:bootstrap`, any reset command,
or the initial-data seeds against existing databases.**

After deployment, reload Banking in the existing staff session. Its personal
balance should load. Check that an ordinary member cannot enter Console, then
initialize one genuinely new member from the new panel and confirm their
J$10,000 balance and unchanged bank reserves.

## Validation

216 tests passed: Banking 152 and Exchange 64. Both type-check suites and the
affected production builds passed. Regression checks cover an existing-database
upgrade, existing staff sessions, staff personal wires and settled stock orders,
ordinary-member denial of Console operations, once-only grants, competing
requests, old grant history, suspended accounts, unchanged reserves and scheduled
rate-policy preservation. Browser checks used isolated in-memory sample data:
both a new member and a staff member received one J$10,000 grant; Banking showed
the staff balance and ledger entry, with no browser errors. Temporary previews
were stopped. Saved local stores and live/cloud data were not changed.
