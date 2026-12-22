/**
 * Credit-card ledger queries. Keep the statement lookups for viewing historical bill links.
 *
 * All return UNEXECUTED Drizzle builders so hooks can hand them to `useLiveQuery` (live on the
 * `imports` / `transactions` tables) and one-shot callers can `.get()`/`.all()`.
 */

import { and, desc, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { FinanceDatabase } from '../runtime';

import { imports, transactions as t } from '../schema';

type DB = FinanceDatabase;

/** Card options come from ledger rows, including older statements without import metadata. */
export function cardAccountNamesQuery(db: DB) {
  return db.selectDistinct({ accountName: t.accountName }).from(t)
    .where(and(eq(t.source, 'cc'), isNotNull(t.accountName)));
}

/** One card statement (import batch) by id. */
export function cardStatementByIdQuery(db: DB, importId: number) {
  return db.select().from(imports).where(eq(imports.id, importId)).limit(1);
}

/**
 * A statement's itemised activity that makes up its Total Payment Due — the card spends (Debit) AND
 * the refunds / cashbacks (Credit), newest first. Excludes the payment-received leg
 * (`cc_payment_received`), which settles the previous balance rather than being part of this bill.
 * Net of these rows (spends − refunds) equals the Total Payment Due when the prior bill was cleared.
 */
export function cardStatementItemsQuery(db: DB, importId: number) {
  return db
    .select()
    .from(t)
    .where(and(eq(t.importId, importId), or(isNull(t.transferRole), ne(t.transferRole, 'cc_payment_received'))))
    .orderBy(desc(t.isoDate), desc(t.id));
}
