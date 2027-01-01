@AGENTS.md

## Auto-categorization (`packages/core/src/categorize/categorize.ts`)

- **Note first.** If a note matches (learned `note` rule, then static note keyword), it picks the
  category and beats the learned payee and merchant brand. A Paytm tag only confirms it: tag agrees →
  no review; tag differs → keep the note's category and flag for review. Intentional transfers
  (transfer tag, or untagged self/received rows) are never re-filed by a note, except one the user taught
  on a money-in row.
- **No note:** learned payee (VPA, then merchant) → Paytm tag → merchant brand → statement kind.
  Medicine & Health brands skip payees that treat animals (`ANIMAL_CARE` in `rules.ts`), so those rows ask.
- **Learning (`learnFromTxn` in `packages/core/src/db/repository.ts`):** a concise note (≤ 2 words) is
  learned *instead of* the payee, so one "snacks" payment doesn't overwrite what a person is usually
  paid for. Without a learnable note, the payee (VPA + merchant) is learned.
- **Money in is learned separately.** A choice on a money-in row is saved as `in_note`, `in_vpa` or
  `in_merchant` and used only for money in, before the general payee rules. App versions that do not know
  these types ignore them, so no schema change was needed.

## Credit-card Activity

- `src/app/reports.tsx` is Activity. Its card filter uses the same scope for the list, counts,
  totals, breakdowns, and Excel export. In the card view, **Received** shows card credits, not income.
- `src/app/import.tsx` stores any preview correction by dedupe key and reapplies it after the save
  rechecks duplicates. A bank bill payment is a self-transfer; the card statement is independent.
  A later file can still turn an undecided payment into a self-transfer.
- The transaction detail offers **Received**, **Refund**, and **Cashback** for card credits.
  These choices change the label only. A card credit also keeps the counting chips: **Self-transfer**,
  **Money Lent**, and the offset (`isRefund`) chip, named **Reduces spending** there and hidden while
  the credit is on a loan. Only real card payments have no chips; a card row marked self-transfer by
  hand can be unmarked. Historical
  bill links are read-only and show statement due, linked payment and difference.
- `restoreFromBytes` rejects a database with a newer schema version before touching live data.
