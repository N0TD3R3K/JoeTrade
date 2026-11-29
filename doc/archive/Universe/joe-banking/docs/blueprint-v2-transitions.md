# Reviewable V2 transitions

Prepared November 28, 2026. No transition is approved or applied by this document.

## Existing founding capital

The live bank attributes legacy K to its original posted funding receipts. Keep
those receipts and every founder/frozen-share ownership record. The standard
1,000/4,000 formation rule applies only to new, explicitly consented V2 funding;
it supplies no conversion ratio for existing K.

A transition proposal must name each company, original capital journal, original
contribution, actual entitled owners, proposed K/C amounts, required owner
consents, approved rule version, independent reviewer and effective time. Resolve
unattributed capital, open ownership transfers, encumbrances and conflicting
claims first. The journal must debit that company's proven K attribution and
credit that same company's C; total currency cannot change. Neither a manager's
personal wallet nor a buyer's sale consideration receives a second payment.

Before an eventual implementation, add a unique original-attribution transition
receipt and a durable cross-service operation. Compare the exact reviewed
ownership/cash snapshot again before posting. The bank and exchange must recover
a lost response exactly once. No execution endpoint exists until the owner
approves the ratio, liquidation rights and consent rules. This avoids treating a
new formation policy as permission to release old K.

## Earlier punitive asset freezes

There were no pre-V2 punitive-case tables or active legacy punitive decisions in
the saved local database at the start of Stage 2. Order holds, founding K, JoeAuth
account status and new V2 restrictions must never be imported as old punishment.

For an actual later import, retain the original decision, applicable schedule,
original start, original duration, instrument/scope, protective-time evidence,
old expiry and version. `favorableFreezePreview` calculates the supported
3d→36h, 7d→4d, 10d→5d, 14d→7d, 21d→11d, 30d→15d and 60d→30d transitions for review. It
preserves the original start, credits attributed protective time once, and makes
already elapsed favorable restrictions immediately expired. It refuses an
unknown duration. An explicit V2 source tag prevents a second conversion.

Only after source provenance, independent review and effective transitional law
are recorded may an import executor replace the old enforcement pointer. Keep
the original row and a unique successor record; never restart the countdown.
Other suspensions keep their durations. A shorter asset freeze must not extend a
trading suspension or release company founding K. The preview performs no live
mutation and cannot supply missing law, evidence or owner consent.

## Migration and rollback

Stop only the owned local preview. Back up both SQLite databases, including a
consistent snapshot of their journals and metadata. Apply bank migrations 0006 and 0007
and exchange migration 0010 without reseeding. Compare every preexisting account,
posted journal, hold, wire, share, lot, loan, capital attribution, policy and rate
operation with the backup. Reconciliation must remain exact to the cent.

Schema rollback uses the complete paired backup while services are stopped. Do
not drop new tables after any live payment or decision: that would destroy its
history. If Stage 2 has accepted new activity, make a fresh paired backup and
prepare an attributed forward repair instead of replacing it with the old copy.
No production migration, deployment or DNS change is authorized by local review.
