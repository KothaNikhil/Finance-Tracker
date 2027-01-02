/**
 * Transaction database operations. Turns normalized import results into stored rows and
 * reads them back, running auto-categorization (Step 4) at save time and learning from the
 * user's edits. Keeps SQL/Drizzle details in one place so screens stay simple.
 */

import { and, desc, eq, inArray, isNull, not, notExists, or, sql } from 'drizzle-orm';

import type { AiAnswer, AiCandidate } from '../ai';
import {
  CARD_CREDIT_LABELS,
  canSetCardPaymentDestination,
  cardActivityOptions,
  cardCreditLabel,
  type CardCreditLabel,
} from '../analytics/card-activity';
import { nextDataUpdatedAt } from './data-updated-at';
import {
  assertWritable,
  deleteMeta,
  getDb,
  getMeta,
  runBulkWrite,
  setMeta,
  withoutViewOnlyGuard,
  type FinanceDatabase,
} from './runtime';
import { seedDatabase } from './seed-database';
import { lastImportQuery, summarizeLastImport, type LastImportSummary } from './queries/transactions';
import {
  categories,
  categoryRules,
  DATA_UPDATED_AT_KEY,
  imports,
  loanAllocations,
  loans,
  paymentModes,
  people,
  subcategories,
  transactions,
  type NewTransactionRow,
  type TransactionRow,
} from './schema';
import {
  buildCategoryIndex,
  categorize,
  normalizeText,
  type CategoryIndex,
  type LearnedRule,
  type MatcherType,
} from '../categorize';
import {
  canSetImportCardPayment,
  cardPaymentFromDuplicate,
  classifyImportCardPayment,
} from '../import/card-payments';
import { indexKnownTxns, type KnownTxn } from '../import/dedupe';
import type { NormalizedTxn } from '../import/types';
import { cardAccountNamesQuery } from './queries/cards';
import {
  isPrincipal,
  isTransferRole,
  loanPartOf,
  roleDirection,
  roleForLoanPart,
  type LoanKind,
  type LoanPart,
} from '../lending/roles';

/** Notes longer than this many words are too free-form to learn as a rule. */
const MAX_LEARNED_NOTE_WORDS = 2;

/** Every stored row's identity by dedupe key — passed to the import pipeline to skip duplicates. */
export function getKnownTxns(): Map<string, KnownTxn> {
  return indexKnownTxns(getDb().select({
    dedupeKey: transactions.dedupeKey,
    direction: transactions.direction,
    originalDirection: transactions.originalDirection,
    kind: transactions.kind,
    accountName: transactions.accountName,
  }).from(transactions).all());
}

/** Every stored transaction row (one-shot read used by the Excel export). */
export function getAllTransactions(): TransactionRow[] {
  return getDb().select().from(transactions).all();
}

/** Build the category lookup index (categories + nested sub-categories) from the database. */
export function getCategoryIndex(): CategoryIndex {
  const db = getDb();
  const cats = db
    .select({ id: categories.id, name: categories.name, emoji: categories.emoji })
    .from(categories)
    .where(eq(categories.isArchived, false))
    .orderBy(categories.sortOrder)
    .all();
  const subs = db
    .select({ id: subcategories.id, categoryId: subcategories.categoryId, name: subcategories.name })
    .from(subcategories)
    .where(eq(subcategories.isArchived, false))
    .orderBy(subcategories.sortOrder)
    .all();
  return buildCategoryIndex(cats, subs);
}

/** The editable payment-mode and "For" (person) lists, for display and pickers. */
export function getLists(): {
  paymentModes: { id: number; name: string }[];
  people: { id: number; name: string }[];
} {
  const db = getDb();
  return {
    paymentModes: db
      .select({ id: paymentModes.id, name: paymentModes.name })
      .from(paymentModes)
      .where(eq(paymentModes.isArchived, false))
      .orderBy(paymentModes.sortOrder)
      .all(),
    people: db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(eq(people.isArchived, false))
      .orderBy(people.sortOrder)
      .all(),
  };
}

/** The rules the categorizer learned from past edits. */
export function getLearnedRules(): LearnedRule[] {
  const rows = getDb()
    .select({
      matcherType: categoryRules.matcherType,
      matcherKey: categoryRules.matcherKey,
      categoryId: categoryRules.categoryId,
      subcategoryId: categoryRules.subcategoryId,
    })
    .from(categoryRules)
    .all();
  return rows.map((r) => ({
    matcherType: r.matcherType as MatcherType,
    matcherKey: r.matcherKey,
    categoryId: r.categoryId,
    subcategoryId: r.subcategoryId,
  }));
}

// ---------------------------------------------------------------------------
// `data_updated_at` marker — see schema `meta` table. Bumped by every function below that changes
// real user data (NOT the startup seed), so sign-in can tell whether a Drive backup is newer than
// this device's data. Stored/read via the raw handle to keep it a simple key/value.
// ---------------------------------------------------------------------------

/** The ISO timestamp of the last local data change, or null if nothing has changed yet. */
export function getDataUpdatedAt(): string | null {
  return getMeta(DATA_UPDATED_AT_KEY);
}

/** Set the `data_updated_at` marker to a specific ISO timestamp (used after a restore). */
export function setDataUpdatedAt(iso: string): void {
  setMeta(DATA_UPDATED_AT_KEY, iso);
}

// ---------------------------------------------------------------------------
// Pending file import that must survive an app reload. Some devices (Samsung Knox App Lock)
// re-authenticate and RELOAD the app when it returns from the file picker, wiping in-memory state
// mid-import. We persist the picked file's cache URI so the Import screen can resume on relaunch.
// ---------------------------------------------------------------------------

const PENDING_IMPORT_KEY = 'pending_import';

export interface PendingImport {
  uri: string;
  label: string;
}

export function setPendingImport(uri: string, label: string): void {
  setMeta(PENDING_IMPORT_KEY, JSON.stringify({ uri, label }));
}

export function getPendingImport(): PendingImport | null {
  try {
    const value = getMeta(PENDING_IMPORT_KEY);
    if (!value) return null;
    const p = JSON.parse(value) as Partial<PendingImport>;
    return typeof p.uri === 'string' ? { uri: p.uri, label: p.label ?? 'statement' } : null;
  } catch {
    return null;
  }
}

export function clearPendingImport(): void {
  try {
    deleteMeta(PENDING_IMPORT_KEY);
  } catch {
    // best-effort; a stale marker is cleared on the next successful import
  }
}

/** Mark the local data as changed right now. Call after any user-initiated data mutation. */
export function touchDataUpdatedAt(): void {
  assertWritable();
  setDataUpdatedAt(nextDataUpdatedAt(getDataUpdatedAt()));
}

/** Spread into any write where the user says how a transaction counts, so imports leave it alone. */
const USER_DECIDED = { cardPaymentUndecided: false } as const;

/** Run the auto-categorizer over one normalized transaction (shared by save + enrich). */
function categorizeTxn(t: NormalizedTxn, index: CategoryIndex, learned: LearnedRule[]) {
  return categorize(
    {
      kind: t.kind,
      direction: t.direction,
      rawTag: t.rawTag,
      counterpartyName: t.counterpartyName,
      counterpartyVpa: t.counterpartyVpa,
      rawDetails: t.rawDetails,
      remarks: t.remarks,
    },
    index,
    learned,
  );
}

/**
 * The stored row for one imported transaction, auto-categorized. Transfers (to your own accounts, or
 * money sent to a person) are always surfaced for review: they're the "money lent?" bucket the user
 * decides on. Applies to every source, incl. Paytm.
 */
function importedRow(
  rawTxn: NormalizedTxn,
  importId: number | null,
  index: CategoryIndex,
  learned: LearnedRule[],
  createdAt: string,
): NewTransactionRow {
  const txn = classifyImportCardPayment(rawTxn);
  const guess = categorizeTxn(txn, index, learned);
  return {
    isoDate: txn.isoDate,
    time: txn.time,
    paise: txn.paise,
    direction: txn.direction,
    originalDirection: txn.originalDirection,
    cardPaymentDestination: txn.cardPaymentDestination,
    cardPaymentUndecided: canSetImportCardPayment(rawTxn) && rawTxn.cardPaymentOverride === undefined,
    kind: txn.kind,
    categoryId: guess.categoryId,
    subcategoryId: guess.subcategoryId,
    counterpartyName: txn.counterpartyName,
    counterpartyVpa: txn.counterpartyVpa,
    accountName: txn.accountName,
    rawDetails: txn.rawDetails,
    rawTag: txn.rawTag,
    remarks: txn.remarks,
    isRefund: txn.kind === 'refund',
    transferRole: txn.transferRole ?? null,
    source: txn.source,
    sourceRef: txn.sourceRef,
    orderId: txn.orderId,
    dedupeKey: txn.dedupeKey,
    importId,
    autoCategorized: guess.categoryId != null,
    needsReview: txn.originalDirection !== 'out' && (guess.needsReview || txn.kind === 'self' || txn.kind === 'sent'),
    createdAt,
  };
}

/**
 * Save new transactions, auto-categorizing each one first. Relies on the unique dedupe key as
 * a final safety net against double-inserts. When `sourceLabel` is given, the batch is recorded as
 * an `imports` row and every inserted transaction is stamped with its `import_id`, so the whole
 * import can be reverted later ({@link revertImport}).
 */
/** Metadata read from a card statement, independent of any bill payment. */
export interface CardStatementMeta {
  cardLast4: string | null;
  statementMonth: string | null; // 'YYYY-MM'
  totalDuePaise: number | null;
}

export function saveTransactions(
  txns: NormalizedTxn[],
  sourceLabel: string | null = null,
  cardMeta: CardStatementMeta | null = null,
): number {
  if (txns.length === 0) return 0;

  const db = getDb();

  // Re-check against what's actually stored (and dedupe within the batch) so a double-tapped Save, a
  // re-import, or a stale caller snapshot can't create an EMPTY import batch or double-insert. Only
  // genuinely-new rows get a batch — otherwise we'd leave a 0-transaction ghost statement behind.
  const existing = getKnownTxns();
  const seen = new Set<string>();
  const fresh = txns.filter((t) => {
    if (existing.has(t.dedupeKey) || seen.has(t.dedupeKey)) return false;
    seen.add(t.dedupeKey);
    return true;
  });
  if (fresh.length === 0) return 0;

  const index = getCategoryIndex();
  const learned = getLearnedRules();
  const now = new Date().toISOString();

  // Record the import batch first so its id can stamp the rows (only when this came from a real
  // import — a null label means "don't track", e.g. an internal insert). Credit-card imports also
  // stamp the statement's card/month/total-due for import history.
  const added = db.transaction((tx) => {
    let importId: number | null = null;
    if (sourceLabel !== null) {
      const ins = tx
        .insert(imports)
        .values({
          sourceLabel: sourceLabel.trim(),
          importedAt: now,
          addedCount: fresh.length,
          updatedCount: 0,
          cardLast4: cardMeta?.cardLast4 ?? null,
          statementMonth: cardMeta?.statementMonth ?? null,
          totalDuePaise: cardMeta?.totalDuePaise ?? null,
        })
        .returning({ id: imports.id })
        .all();
      importId = ins[0].id;
    }

    const rows = fresh.map((t) => importedRow(t, importId, index, learned, now));
    insertTransactionRows(tx, rows);
    return rows.length;
  });
  touchDataUpdatedAt();
  return added;
}

/**
 * SQLite caps how many values one statement can bind (32,766 in the builds we ship), and each
 * transaction row binds about 24. Insert in chunks so a full-year statement can't overflow it.
 */
const INSERT_CHUNK_ROWS = 500;

function insertTransactionRows(db: Pick<ReturnType<typeof getDb>, 'insert'>, rows: NewTransactionRow[]): void {
  for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
    db.insert(transactions)
      .values(rows.slice(start, start + INSERT_CHUNK_ROWS))
      .onConflictDoNothing({ target: transactions.dedupeKey })
      .run();
  }
}

export interface ImportFileBatch {
  sourceLabel: string;
  txns: NormalizedTxn[];
  cardMeta?: CardStatementMeta | null;
}

/** Rows categorized and inserted per step of {@link saveImportBatch}; small enough to keep a step short. */
export const IMPORT_STEP_ROWS = 250;

export interface ImportBatchProgress {
  saved: number;
  total: number;
}

export interface ImportBatchOptions {
  onProgress?: (progress: ImportBatchProgress) => void;
  /** Awaited before each step. The website passes one that lets the browser paint and handle input. */
  pause?: () => Promise<void>;
}

/**
 * Save several statement files as one reversible import batch while retaining a separate statement
 * record for each file. Separate records preserve credit-card metadata used for bill linking.
 *
 * Rows are categorized and inserted in steps of {@link IMPORT_STEP_ROWS}, each in its own
 * transaction, with `pause` in between so a large import doesn't freeze the page. The whole save is a
 * bulk write ({@link runBulkWrite}): the apps don't upload the file meanwhile, and other code hears
 * about the change once, at the end (`touchDataUpdatedAt`). If a step fails, including when view only
 * starts part way, the rows this batch inserted are removed again. If the database is replaced part
 * way, the save stops with {@link DatabaseReplacedError} and touches nothing.
 */
export function saveImportBatch(files: ImportFileBatch[], options: ImportBatchOptions = {}): Promise<number> {
  return runBulkWrite(() => saveImportBatchInSteps(files, options));
}

/** The database was replaced (e.g. reloaded from Drive) while a write was between steps. */
export class DatabaseReplacedError extends Error {
  constructor(message = 'Your data was reloaded during the import, so the import was not saved. Add the files again.') {
    super(message);
    this.name = 'DatabaseReplacedError';
  }
}

async function saveImportBatchInSteps(
  files: ImportFileBatch[],
  { onProgress, pause = () => Promise.resolve() }: ImportBatchOptions,
): Promise<number> {
  const db = getDb();
  const existing = getKnownTxns();
  const seen = new Set<string>();
  const freshFiles = files
    .map((file) => ({
      ...file,
      txns: file.txns.filter((txn) => {
        if (existing.has(txn.dedupeKey) || seen.has(txn.dedupeKey)) return false;
        seen.add(txn.dedupeKey);
        return true;
      }),
    }))
    .filter((file) => file.txns.length > 0);
  if (freshFiles.length === 0) return 0;

  const index = getCategoryIndex();
  const learned = getLearnedRules();
  const now = new Date().toISOString();
  const batchKey = `web-${now}-${Math.random().toString(36).slice(2, 10)}`;
  const importIds = db.transaction((tx) => freshFiles.map((file) => tx
    .insert(imports)
    .values({
      sourceLabel: file.sourceLabel.trim(),
      batchKey,
      importedAt: now,
      addedCount: file.txns.length,
      updatedCount: 0,
      cardLast4: file.cardMeta?.cardLast4 ?? null,
      statementMonth: file.cardMeta?.statementMonth ?? null,
      totalDuePaise: file.cardMeta?.totalDuePaise ?? null,
    })
    .returning({ id: imports.id })
    .all()[0].id));

  const steps = freshFiles.flatMap((file, fileIndex) => {
    const chunks: { importId: number; txns: NormalizedTxn[] }[] = [];
    for (let start = 0; start < file.txns.length; start += IMPORT_STEP_ROWS) {
      chunks.push({ importId: importIds[fileIndex], txns: file.txns.slice(start, start + IMPORT_STEP_ROWS) });
    }
    return chunks;
  });
  const total = freshFiles.reduce((sum, file) => sum + file.txns.length, 0);
  let saved = 0;
  try {
    for (const step of steps) {
      await pause();
      if (getDb() !== db) throw new DatabaseReplacedError();
      const rows = step.txns.map((txn) => importedRow(txn, step.importId, index, learned, now));
      db.transaction((tx) => insertTransactionRows(tx, rows));
      saved += rows.length;
      onProgress?.({ saved, total });
    }
    touchDataUpdatedAt();
  } catch (error) {
    // A replaced database is closed, and the open one never had this batch: nothing to undo.
    if (error instanceof DatabaseReplacedError) throw error;
    try {
      deleteImportBatchRows(withoutViewOnlyGuard(db), importIds);
    } catch (cleanupError) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} Part of the import was saved; revert the last import to remove it.`,
        { cause: cleanupError },
      );
    }
    throw error;
  }
  return saved;
}

/**
 * Remove a just-inserted batch whose save failed part way, from the database it was written to.
 * Nothing else can reference its rows yet.
 */
function deleteImportBatchRows(db: FinanceDatabase, importIds: number[]): void {
  db.transaction((tx) => {
    tx.delete(transactions).where(inArray(transactions.importId, importIds)).run();
    tx.delete(imports).where(inArray(imports.id, importIds)).run();
  });
}

/**
 * The most recent import batch (for the "revert last import" affordance), or null when none. A
 * multi-file web batch is summed, because reverting it removes every file in the batch.
 */
export function getLastImport(): LastImportSummary | null {
  return summarizeLastImport(lastImportQuery(getDb()).all());
}

/**
 * Revert a whole import: delete every transaction it added (including any the user has since edited
 * or attached to a loan — their loan links / split allocations are cleaned up), then drop the import
 * record. Duplicates it merely reconciled belong to earlier imports and are left untouched. Returns
 * how many transactions were removed.
 */
export function revertImport(importId: number): number {
  const db = getDb();
  const selected = db.select({ batchKey: imports.batchKey }).from(imports).where(eq(imports.id, importId)).get();
  const importIds = selected?.batchKey
    ? db.select({ id: imports.id }).from(imports).where(eq(imports.batchKey, selected.batchKey)).all().map((row) => row.id)
    : [importId];
  const ids = db.select({ id: transactions.id }).from(transactions).where(inArray(transactions.importId, importIds)).all().map((r) => r.id);
  if (ids.length > 0) {
    db.delete(loanAllocations).where(inArray(loanAllocations.txnId, ids)).run(); // FK children first
    db.delete(transactions).where(inArray(transactions.id, ids)).run();
  }
  // Any bank bill-payment linked to this (card) statement loses its link + card-payment role.
  db.update(transactions)
    .set({ linkedImportId: null, transferRole: null })
    .where(inArray(transactions.linkedImportId, importIds))
    .run();
  db.delete(imports).where(inArray(imports.id, importIds)).run();
  touchDataUpdatedAt();
  return ids.length;
}

/** Outcome of reconciling an import's duplicates against already-stored rows. */
export interface ReconcileResult {
  /** Rows whose category/tag/note was filled in from the other source (they agreed or we had none). */
  updated: number;
  /** Rows flagged "Needs review" because our category disagreed with the Paytm tag — user decides. */
  flagged: number;
}

/**
 * Reconcile shared UPI rows across statements, independent of import order. A payment made through
 * Paytm also lands on the bank statement with the same RRN, so whichever is imported first "owns"
 * the stored row and the later one is a duplicate.
 *
 * We never silently let the Paytm tag win over a category we computed ourselves. For each duplicate:
 *  - If a Paytm tag and our category DISAGREE → flag the row "Needs review" (keep our category, show
 *    the tag) and let the user decide. Their pick is learned via {@link setTransactionCategory}.
 *  - If they agree, or the stored row had no category yet → fill in the category/tag/note.
 * This runs in both directions (bank→Paytm and Paytm→bank). Rows the user has already decided on
 * (category manually set OR cleared) are never touched.
 */
export function reconcileDuplicatesFromImport(dupes: NormalizedTxn[]): ReconcileResult {
  if (dupes.length === 0) return { updated: 0, flagged: 0 };

  const db = getDb();
  const index = getCategoryIndex();
  const learned = getLearnedRules();
  let updated = 0;
  let flagged = 0;

  for (const d of dupes) {
    const s = db
      .select({
        id: transactions.id,
        paise: transactions.paise,
        direction: transactions.direction,
        originalDirection: transactions.originalDirection,
        cardPaymentDestination: transactions.cardPaymentDestination,
        cardPaymentUndecided: transactions.cardPaymentUndecided,
        categoryId: transactions.categoryId,
        rawTag: transactions.rawTag,
        remarks: transactions.remarks,
        autoCategorized: transactions.autoCategorized,
        needsReview: transactions.needsReview,
      })
      .from(transactions)
      .where(eq(transactions.dedupeKey, d.dedupeKey))
      .get();
    if (!s) continue;
    // "Not a card payment" chosen on the preview, for a row saved before the person confirmed.
    if (d.cardPaymentOverride === false && s.cardPaymentUndecided && s.paise === d.paise) {
      const wasPayment = s.direction === 'self' && s.originalDirection === 'out';
      const fresh = wasPayment ? importedRow(d, null, index, learned, '') : null;
      db.update(transactions)
        .set({
          ...USER_DECIDED,
          ...(fresh && {
            direction: fresh.direction,
            originalDirection: null,
            cardPaymentDestination: null,
            needsReview: fresh.needsReview,
          }),
          ...(fresh && s.categoryId == null && {
            categoryId: fresh.categoryId,
            subcategoryId: fresh.subcategoryId,
            autoCategorized: fresh.autoCategorized,
          }),
        })
        .where(eq(transactions.id, s.id))
        .run();
      if (fresh) {
        updated++;
        continue;
      }
    }
    const payment = cardPaymentFromDuplicate(s, d);
    if (payment) {
      // A card payment counts nowhere, so there is no category to disagree about.
      const addsTag = !s.rawTag?.trim() && !!d.rawTag?.trim();
      const chosenOnPreview = d.cardPaymentOverride !== undefined;
      if (!payment.changesCounting && !addsTag && !chosenOnPreview) continue;
      db.update(transactions)
        .set({
          ...payment.values,
          ...(chosenOnPreview ? USER_DECIDED : {}),
          rawTag: addsTag ? d.rawTag : s.rawTag,
          remarks: s.remarks?.trim() ? s.remarks : d.remarks,
        })
        .where(eq(transactions.id, s.id))
        .run();
      if (payment.changesCounting || addsTag) updated++;
      continue;
    }
    // A definite user decision (category set OR cleared) is sacred — never override it.
    if (s.autoCategorized === false && s.needsReview === false) continue;

    const incomingTagged = !!(d.rawTag && d.rawTag.trim() !== '');
    const storedTagged = !!(s.rawTag && s.rawTag.trim() !== '');
    const fillRemarks = s.remarks && s.remarks.trim() !== '' ? s.remarks : d.remarks;

    if (incomingTagged) {
      // Both Paytm (an overlapping re-import) — same tag, nothing to reconcile.
      if (storedTagged) continue;

      // Stored row is an untagged bank row; the incoming Paytm row brings the tag.
      const withTag = categorizeTxn(d, index, learned);
      if (withTag.categoryId == null) {
        // Tag is a transfer / unrecognised — no category to compare; just attach it for context.
        db.update(transactions).set({ rawTag: d.rawTag, remarks: fillRemarks }).where(eq(transactions.id, s.id)).run();
        updated++;
      } else if (s.categoryId != null && s.categoryId !== withTag.categoryId) {
        // Disagreement → keep OUR category, surface the tag, and let the user decide.
        db.update(transactions).set({ rawTag: d.rawTag, remarks: fillRemarks, needsReview: true }).where(eq(transactions.id, s.id)).run();
        flagged++;
      } else {
        // Agreement, or we had no category yet → adopt the tag's category.
        const needsReview = withTag.needsReview || d.kind === 'self' || d.kind === 'sent';
        db.update(transactions)
          .set({
            categoryId: withTag.categoryId,
            subcategoryId: withTag.subcategoryId,
            rawTag: d.rawTag,
            remarks: fillRemarks,
            autoCategorized: true,
            needsReview,
          })
          .where(eq(transactions.id, s.id))
          .run();
        updated++;
      }
      continue;
    }

    // Incoming row has no tag (a bank row). Only meaningful if the STORED row is a Paytm-tagged one
    // whose tag-category could disagree with what the richer bank narration independently implies.
    if (storedTagged && s.categoryId != null) {
      const our = categorizeTxn({ ...d, rawTag: null }, index, learned);
      if (our.categoryId != null && our.categoryId !== s.categoryId) {
        db.update(transactions).set({ needsReview: true }).where(eq(transactions.id, s.id)).run();
        flagged++;
      }
    }
  }

  if (updated > 0 || flagged > 0) touchDataUpdatedAt();
  return { updated, flagged };
}

/** Stored payments this import would change to card self-transfers, or give a destination card. */
export function countPendingCardPayments(dupes: readonly NormalizedTxn[]): number {
  if (dupes.length === 0) return 0;
  const db = getDb();
  const pending = new Set<string>();
  for (const d of dupes) {
    const stored = db
      .select({
        paise: transactions.paise,
        direction: transactions.direction,
        originalDirection: transactions.originalDirection,
        cardPaymentDestination: transactions.cardPaymentDestination,
        cardPaymentUndecided: transactions.cardPaymentUndecided,
      })
      .from(transactions)
      .where(eq(transactions.dedupeKey, d.dedupeKey))
      .get();
    if (stored && cardPaymentFromDuplicate(stored, d)?.changesCounting) pending.add(d.dedupeKey);
  }
  return pending.size;
}

/** Upsert a single learned rule (increments hit count when the mapping is reinforced). */
function upsertRule(
  matcherType: MatcherType,
  matcherKey: string,
  categoryId: number,
  subcategoryId: number | null,
  now: string,
): void {
  if (!matcherKey) return;
  getDb()
    .insert(categoryRules)
    .values({ matcherType, matcherKey, categoryId, subcategoryId, updatedAt: now })
    .onConflictDoUpdate({
      target: [categoryRules.matcherType, categoryRules.matcherKey],
      set: {
        categoryId,
        subcategoryId,
        updatedAt: now,
        hitCount: sql`${categoryRules.hitCount} + 1`,
      },
    })
    .run();
}

/**
 * Set a transaction's category from a user edit. Clears the "needs review" flag, marks the row
 * as manually categorized, and (unless `learn` is false) teaches the categorizer so future
 * imports of the same payee land in the same category.
 */
export function setTransactionCategory(
  txnId: number,
  categoryId: number,
  subcategoryId: number | null,
  opts: { learn?: boolean } = {},
): void {
  const db = getDb();
  db.update(transactions)
    .set({ categoryId, subcategoryId, needsReview: false, autoCategorized: false, ...USER_DECIDED })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();

  if (opts.learn === false) return;
  learnFromTxn(txnId, categoryId, subcategoryId);
}

// --- Money-lent loans (groupings) ---------------------------------------------

/** Read a loan's kind + person (used to derive a transaction's role when attaching). */
function getLoanMeta(loanId: number): { kind: LoanKind; personId: number } | null {
  const row = getDb().select({ kind: loans.kind, personId: loans.personId }).from(loans).where(eq(loans.id, loanId)).get();
  return row ? { kind: row.kind as LoanKind, personId: row.personId } : null;
}

/** Create a loan (grouping) for a person and return its id. */
export function createLoan(input: { name?: string; personId: number; kind: LoanKind }): number {
  const now = new Date().toISOString();
  const inserted = getDb()
    .insert(loans)
    .values({ name: (input.name ?? '').trim(), personId: input.personId, kind: input.kind, createdAt: now, updatedAt: now })
    .returning({ id: loans.id })
    .all();
  touchDataUpdatedAt();
  return inserted[0].id;
}

/**
 * Update a loan's editable fields (name / person / kind).
 *
 * Direction and person are baked into every attached transaction's role, so changing either has to
 * re-derive them or the per-person ledger keeps signing against the old side. Each row keeps its
 * part; only the role that encodes the loan's direction moves. A hand-entered row's `direction`
 * follows its new role, while an imported row keeps the direction its statement reported.
 */
export function updateLoan(loanId: number, patch: { name?: string; personId?: number; kind?: LoanKind }): void {
  const db = getDb();
  const before = getLoanMeta(loanId);
  if (!before) return;
  if (patch.kind !== undefined && patch.kind !== before.kind && loanHasImportedEntries(loanId)) {
    throw new Error(
      'This loan has bank entries attached. Detach them first, or create a new loan for the other direction.',
    );
  }

  const set: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.personId !== undefined) set.personId = patch.personId;
  if (patch.kind !== undefined) set.kind = patch.kind;
  db.update(loans).set(set).where(eq(loans.id, loanId)).run();

  const kindChanged = patch.kind !== undefined && patch.kind !== before.kind;
  const personChanged = patch.personId !== undefined && patch.personId !== before.personId;
  if (kindChanged || personChanged) {
    const kind = patch.kind ?? before.kind;
    const personId = patch.personId ?? before.personId;
    const attached = db
      .select({ id: transactions.id, transferRole: transactions.transferRole, source: transactions.source })
      .from(transactions)
      .where(eq(transactions.loanId, loanId))
      .all();
    for (const row of attached) {
      const rowPatch: Partial<NewTransactionRow> = {};
      if (personChanged) rowPatch.personId = personId;
      if (kindChanged) {
        const role = roleForLoanPart(kind, loanPartOf(row.transferRole) ?? 'principal');
        rowPatch.transferRole = role;
        if (row.source === 'manual') rowPatch.direction = roleDirection(role);
      }
      db.update(transactions).set(rowPatch).where(eq(transactions.id, row.id)).run();
    }

    const sliced = db
      .select({ txnId: loanAllocations.txnId })
      .from(loanAllocations)
      .where(eq(loanAllocations.loanId, loanId))
      .all();
    for (const txnId of new Set(sliced.map((row) => row.txnId))) resyncSplitTxn(txnId);
  }
  touchDataUpdatedAt();
}

/**
 * True when an imported (bank/statement) row is on this loan, attached whole or as a split slice.
 * Its direction is the bank's record, so flipping the loan's direction would mislabel it.
 */
export function loanHasImportedEntries(loanId: number): boolean {
  const db = getDb();
  const direct = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.loanId, loanId), sql`${transactions.source} <> 'manual'`))
    .get();
  if (direct) return true;
  const sliced = db
    .select({ id: transactions.id })
    .from(loanAllocations)
    .innerJoin(transactions, eq(transactions.id, loanAllocations.txnId))
    .where(and(eq(loanAllocations.loanId, loanId), sql`${transactions.source} <> 'manual'`))
    .get();
  return !!sliced;
}

/** Mark a loan closed (collapsed on the Lent tab, out of totals) or reopen it. */
export function setLoanClosed(loanId: number, closed: boolean): void {
  getDb().update(loans).set({ closed, updatedAt: new Date().toISOString() }).where(eq(loans.id, loanId)).run();
  touchDataUpdatedAt();
}

/** Delete a loan — its transactions are detached (kept as ordinary rows), then the loan is removed. */
export function deleteLoan(loanId: number): void {
  const db = getDb();
  // Directly-attached transactions → back to ordinary, untagged rows.
  db.update(transactions).set({ loanId: null, transferRole: null }).where(eq(transactions.loanId, loanId)).run();
  // Split allocations pointing at this loan: remember their txns, drop the slices, then clear the
  // role on any split txn left with no remaining allocation (it's no longer part of any loan).
  const affected = db.select({ txnId: loanAllocations.txnId }).from(loanAllocations).where(eq(loanAllocations.loanId, loanId)).all();
  db.delete(loanAllocations).where(eq(loanAllocations.loanId, loanId)).run();
  for (const txnId of new Set(affected.map((row) => row.txnId))) resyncSplitTxn(txnId);
  db.delete(loans).where(eq(loans.id, loanId)).run();
  touchDataUpdatedAt();
}

/**
 * Recompute a split transaction's representative role and person from the slices it still has, so a
 * loan edit or deletion cannot leave it signed against the wrong side of the ledger.
 */
function resyncSplitTxn(txnId: number): void {
  const db = getDb();
  const remaining = db
    .select({
      loanId: loanAllocations.loanId,
      part: loanAllocations.part,
    })
    .from(loanAllocations)
    .where(eq(loanAllocations.txnId, txnId))
    .all();
  if (remaining.length === 0) {
    db.update(transactions).set({ transferRole: null }).where(and(eq(transactions.id, txnId), isNull(transactions.loanId))).run();
    return;
  }

  const current = db
    .select({ transferRole: transactions.transferRole })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  const fallbackPart = loanPartOf(current?.transferRole);
  const resolved = remaining.map((allocation) => {
    const meta = getLoanMeta(allocation.loanId);
    const part: LoanPart | null =
      allocation.part === 'principal' ||
      allocation.part === 'repayment' ||
      allocation.part === 'interest'
        ? allocation.part
        : fallbackPart;
    return meta && part
      ? { role: roleForLoanPart(meta.kind, part), personId: meta.personId }
      : null;
  });
  const roles = resolved.flatMap((entry) => (entry ? [entry.role] : []));
  const representative =
    roles.find((role) => isPrincipal(role)) ??
    roles[0] ??
    (isTransferRole(current?.transferRole) ? current.transferRole : null);
  const personIds = new Set(
    resolved.flatMap((entry) => (entry ? [entry.personId] : [])),
  );
  db.update(transactions)
    .set({
      transferRole: representative,
      personId:
        personIds.size === 1 ? resolved.find((entry) => entry)?.personId ?? null : null,
    })
    .where(and(eq(transactions.id, txnId), isNull(transactions.loanId)))
    .run();
}

/**
 * Attach a transaction to a loan as the given part (principal / repayment / interest). Sets the
 * derived transfer role + the loan's person, clears the review flag, and — for a manual entry —
 * syncs `direction` to the part (an imported row keeps its real statement direction).
 */
export function attachTransactionToLoan(txnId: number, loanId: number, part: LoanPart): void {
  const meta = getLoanMeta(loanId);
  if (!meta) return;
  const role = roleForLoanPart(meta.kind, part);
  const db = getDb();
  const patch: Partial<NewTransactionRow> = {
    loanId,
    linkedImportId: null,
    transferRole: role,
    personId: meta.personId,
    needsReview: false,
    ...USER_DECIDED,
  };
  const row = db.select({ source: transactions.source }).from(transactions).where(eq(transactions.id, txnId)).get();
  if (row?.source === 'manual') patch.direction = roleDirection(role);
  // A single-loan attachment and a split are mutually exclusive — drop any prior split.
  db.delete(loanAllocations).where(eq(loanAllocations.txnId, txnId)).run();
  db.update(transactions).set(patch).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/**
 * Split ONE transaction into several slices, each `{loan, part, amount}` — e.g. a lump repayment that
 * clears two loans, or a payment that is part repayment + part interest on the same loan (the same
 * loan may appear in more than one slice). Every slice's role must move money the SAME way (a single
 * transaction has one direction), which rules out mixing lending-out principal with repayment/interest
 * or mixing lent- and borrowed-loan slices. The transaction keeps ONE representative `transfer_role`
 * (a principal/repayment role is preferred when parts are mixed, so returning principal isn't counted
 * as income); each slice's own `part` drives the exact per-loan roll-up. Replaces any prior
 * attachment/split on the txn.
 */
export function splitTransactionAcrossLoans(
  txnId: number,
  allocations: { loanId: number; part: LoanPart; paise: number }[],
): void {
  const db = getDb();
  const source = db
    .select({
      source: transactions.source,
      direction: transactions.direction,
      paise: transactions.paise,
    })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!source) throw new Error('Source transaction not found.');
  if (!Number.isSafeInteger(source.paise) || source.paise <= 0) {
    throw new Error('Source transaction amount must be a positive integer in paise.');
  }
  if (allocations.length === 0) {
    throw new Error('Add at least one split allocation.');
  }
  if (
    allocations.some(
      (allocation) =>
        !Number.isSafeInteger(allocation.paise) ||
        allocation.paise <= 0 ||
        !['principal', 'repayment', 'interest'].includes(allocation.part),
    )
  ) {
    throw new Error('Every split allocation must have a valid part and a positive integer amount.');
  }

  const allocatedPaise = allocations.reduce((sum, allocation) => sum + allocation.paise, 0);
  if (!Number.isSafeInteger(allocatedPaise) || allocatedPaise > source.paise) {
    throw new Error('Allocated total cannot exceed the source transaction.');
  }

  const slices = allocations;
  const metas = slices.map((a) => ({ ...a, meta: getLoanMeta(a.loanId) }));
  if (metas.some((m) => m.meta == null)) throw new Error('Every split allocation must reference an existing loan.');
  const roles = metas.map((m) => roleForLoanPart(m.meta!.kind, m.part));
  const directions = roles.map(roleDirection);
  if (new Set(directions).size > 1) {
    throw new Error('All split allocations must move money in the same direction.');
  }
  if (
    source.source !== 'manual' &&
    (source.direction !== 'in' && source.direction !== 'out' || directions[0] !== source.direction)
  ) {
    throw new Error('Split allocation direction must match the source transaction.');
  }

  // Representative role for the whole txn (drives analytics + labelling). Prefer a principal/repayment
  // (excluded-from-totals) role when the split mixes parts, so returned principal isn't counted as income.
  const role = roles.find((r) => isPrincipal(r)) ?? roles[0];
  const personIds = new Set(metas.map((m) => m.meta!.personId));
  const now = new Date().toISOString();

  const patch: Partial<NewTransactionRow> = {
    loanId: null,
    linkedImportId: null,
    transferRole: role,
    personId: personIds.size === 1 ? metas[0].meta!.personId : null,
    needsReview: false,
    ...USER_DECIDED,
  };
  if (source.source === 'manual') patch.direction = roleDirection(role);

  db.delete(loanAllocations).where(eq(loanAllocations.txnId, txnId)).run();
  db.update(transactions).set(patch).where(eq(transactions.id, txnId)).run();
  for (const s of slices) {
    db.insert(loanAllocations).values({ txnId, loanId: s.loanId, part: s.part, paise: s.paise, createdAt: now }).run();
  }
  touchDataUpdatedAt();
}

/** Detach a transaction from its loan / split (back to an ordinary, untagged transaction). */
export function detachTransactionFromLoan(txnId: number): void {
  const db = getDb();
  db.delete(loanAllocations).where(eq(loanAllocations.txnId, txnId)).run();
  db.update(transactions).set({ loanId: null, transferRole: null }).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/** A hand-entered transaction added directly into a loan (e.g. a cash repayment). */
export interface LoanTxnInput {
  loanId: number;
  part: LoanPart;
  paise: number;
  isoDate: string; // YYYY-MM-DD
  remarks?: string | null;
}

/** Add a manual transaction into a loan. Returns the new row id. */
export function addLoanTransaction(input: LoanTxnInput): number {
  const meta = getLoanMeta(input.loanId);
  if (!meta) throw new Error('Loan not found');
  const role = roleForLoanPart(meta.kind, input.part);
  const now = new Date().toISOString();
  const row: NewTransactionRow = {
    isoDate: input.isoDate,
    time: null,
    paise: input.paise,
    direction: roleDirection(role),
    kind: 'other',
    personId: meta.personId,
    transferRole: role,
    loanId: input.loanId,
    remarks: input.remarks ?? null,
    source: 'manual',
    dedupeKey: `manual:${now}:${Math.random().toString(36).slice(2, 10)}`,
    needsReview: false,
    createdAt: now,
  };
  const inserted = getDb().insert(transactions).values(row).returning({ id: transactions.id }).all();
  touchDataUpdatedAt();
  return inserted[0].id;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The fields of a hand-entered loan entry the user may correct afterwards. */
export interface LoanTxnPatch {
  part?: LoanPart;
  paise?: number;
  isoDate?: string;
  remarks?: string | null;
}

/**
 * Read back a hand-entered loan entry so it can be edited. Returns null for an imported row: its
 * parsed facts are a record of what the bank reported, not the user's own data.
 */
export function getEditableLoanTransaction(
  txnId: number,
): { loanId: number; part: LoanPart; paise: number; isoDate: string; remarks: string | null } | null {
  const row = getDb()
    .select({
      loanId: transactions.loanId,
      transferRole: transactions.transferRole,
      paise: transactions.paise,
      isoDate: transactions.isoDate,
      remarks: transactions.remarks,
      source: transactions.source,
    })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row || row.source !== 'manual' || row.loanId == null) return null;
  return {
    loanId: row.loanId,
    part: loanPartOf(row.transferRole) ?? 'principal',
    paise: row.paise,
    isoDate: row.isoDate,
    remarks: row.remarks,
  };
}

/**
 * Correct a hand-entered loan entry. Only rows the user typed in themselves are editable — an
 * imported row's amount, date and statement text stay exactly as the bank reported them, and are
 * rejected here rather than in the UI so no caller can bypass the rule.
 */
export function updateLoanTransaction(txnId: number, patch: LoanTxnPatch): void {
  const db = getDb();
  const row = db
    .select({
      loanId: transactions.loanId,
      transferRole: transactions.transferRole,
      source: transactions.source,
    })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) throw new Error('Transaction not found.');
  if (row.source !== 'manual') throw new Error('Only a manually added entry can be edited.');
  if (row.loanId == null) throw new Error('This entry is not attached to a loan.');

  const meta = getLoanMeta(row.loanId);
  if (!meta) throw new Error('Loan not found');

  const update: Partial<NewTransactionRow> = {};
  if (patch.paise !== undefined) {
    if (!Number.isSafeInteger(patch.paise) || patch.paise <= 0) {
      throw new Error('Amount must be a positive integer in paise.');
    }
    update.paise = patch.paise;
  }
  if (patch.isoDate !== undefined) {
    if (!ISO_DATE.test(patch.isoDate)) throw new Error('Date must be an ISO YYYY-MM-DD string.');
    update.isoDate = patch.isoDate;
  }
  if (patch.remarks !== undefined) update.remarks = patch.remarks;
  if (patch.part !== undefined) {
    const role = roleForLoanPart(meta.kind, patch.part);
    update.transferRole = role;
    update.direction = roleDirection(role);
  }

  db.update(transactions).set(update).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/**
 * Remove a hand-entered loan entry outright. An imported row is never deleted here — detaching it
 * from the loan is the correct action and leaves the bank's record in Activity.
 */
export function deleteLoanTransaction(txnId: number): void {
  const db = getDb();
  const row = db
    .select({ source: transactions.source, loanId: transactions.loanId })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) throw new Error('Transaction not found.');
  if (row.source !== 'manual') throw new Error('Only a manually added entry can be deleted here.');
  if (row.loanId == null) throw new Error('This entry is not attached to a loan.');

  db.delete(loanAllocations).where(eq(loanAllocations.txnId, txnId)).run();
  db.delete(transactions).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/**
 * Teach the categorizer from a confirmed row. A concise note is the reason for the category, so it
 * is learned INSTEAD of the payee — otherwise one "snacks" payment to a person would overwrite what
 * that person is usually paid for. Without a learnable note, learn the payee (VPA + merchant).
 * A money-in row teaches money in only, so what someone sends you never files what you pay them.
 */
function learnFromTxn(txnId: number, categoryId: number, subcategoryId: number | null): void {
  const row = getDb()
    .select({
      direction: transactions.direction,
      vpa: transactions.counterpartyVpa,
      name: transactions.counterpartyName,
      remarks: transactions.remarks,
      note: transactions.note,
    })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) return;

  const now = new Date().toISOString();

  // Only CONCISE notes (e.g. "uthappam", "biriyani") become rules; long free text would be noisy.
  // Prefer the user's hand-typed note over the imported remarks.
  const moneyIn = row.direction === 'in';
  const note = normalizeText(row.note || row.remarks);
  if (note && note.split(' ').length <= MAX_LEARNED_NOTE_WORDS) {
    upsertRule(moneyIn ? 'in_note' : 'note', note, categoryId, subcategoryId, now);
    return;
  }

  upsertRule(moneyIn ? 'in_vpa' : 'vpa', normalizeText(row.vpa), categoryId, subcategoryId, now);
  upsertRule(moneyIn ? 'in_merchant' : 'merchant', normalizeText(row.name), categoryId, subcategoryId, now);
}

/**
 * Set (or clear) a transaction's hand-typed note. Kept separate from the imported `remarks` so the
 * original statement wording is preserved. Pass an empty string to clear the note. Does NOT itself
 * re-categorize — the caller decides whether to follow up with {@link recategorizeTransaction}.
 */
export function setTransactionNote(txnId: number, note: string): void {
  const trimmed = note.trim();
  getDb()
    .update(transactions)
    .set({ note: trimmed === '' ? null : trimmed })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();
}

/** Assign a transaction to a person unless its person is controlled by a loan. */
export function setTransactionPerson(txnId: number, personId: number | null): void {
  const db = getDb();
  const row = db
    .select({ loanId: transactions.loanId, transferRole: transactions.transferRole })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) throw new Error(`Transaction ${txnId} was not found.`);
  const isSplitLoanTransaction = db
    .select({ id: loanAllocations.id })
    .from(loanAllocations)
    .where(eq(loanAllocations.txnId, txnId))
    .get();
  // Only loan roles tie the person to a loan. Card bill payments and gifts/donations keep a free choice.
  if (row.loanId != null || loanPartOf(row.transferRole) != null || isSplitLoanTransaction) {
    throw new Error('The person on a loan transaction is managed by its loan.');
  }
  db.update(transactions).set({ personId }).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/** Set or clear a transaction's payment mode. */
export function setTransactionPaymentMode(txnId: number, paymentModeId: number | null): void {
  getDb().update(transactions).set({ paymentModeId }).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/**
 * Re-run the auto-categorizer over one existing transaction using everything learned so far (the
 * user's note included), and apply the result. Overwrites the current category — this is an explicit
 * user action ("re-categorize based on learning thus far"). Marks the row as auto-categorized and
 * sets its review flag from the fresh guess. Returns the resolved category id (null if uncategorized).
 */
export function recategorizeTransaction(txnId: number): number | null {
  const db = getDb();
  const row = db.select().from(transactions).where(eq(transactions.id, txnId)).get();
  if (!row) return null;

  const guess = categorize(
    {
      kind: row.kind as NormalizedTxn['kind'],
      direction: row.direction as NormalizedTxn['direction'],
      rawTag: row.rawTag,
      counterpartyName: row.counterpartyName,
      counterpartyVpa: row.counterpartyVpa,
      rawDetails: row.rawDetails,
      remarks: row.remarks,
      userNote: row.note,
    },
    getCategoryIndex(),
    getLearnedRules(),
  );

  db.update(transactions)
    .set({
      categoryId: guess.categoryId,
      subcategoryId: guess.subcategoryId,
      autoCategorized: guess.categoryId != null,
      needsReview: guess.needsReview,
    })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();
  return guess.categoryId;
}

/**
 * Accept ONE row's current auto-categorization: clear its review flag, mark it as a deliberate
 * decision (so cross-source reconciliation won't re-flag it), and learn from the confirmed category.
 * For an uncategorized row (e.g. a transfer) it simply stops flagging it for review.
 */
export function acceptTransactionReview(txnId: number): void {
  const db = getDb();
  const row = db
    .select({ categoryId: transactions.categoryId, subcategoryId: transactions.subcategoryId })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) return;
  db.update(transactions)
    .set({ needsReview: false, autoCategorized: false, ...USER_DECIDED })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();
  if (row.categoryId != null) learnFromTxn(txnId, row.categoryId, row.subcategoryId);
}

/** Rows with no category that should have one: not a self-transfer, loan entry or card-payment leg. */
function isMissingCategory() {
  return and(
    isNull(transactions.categoryId),
    inArray(transactions.direction, ['in', 'out']),
    isNull(transactions.loanId),
    isNull(transactions.transferRole),
    notExists(getDb().select({ id: loanAllocations.id }).from(loanAllocations).where(eq(loanAllocations.txnId, transactions.id))),
  )!;
}

export interface AcceptAllResult {
  accepted: number;
  /** Rows still in review, because there is no category to accept. */
  left: number;
}

/** Accept every guess still awaiting review. Rows that are missing a category stay in review. */
export function acceptAllReviews(): AcceptAllResult {
  const db = getDb();
  const inReview = eq(transactions.needsReview, true);
  const countInReview = () => db.select({ n: sql<number>`count(*)` }).from(transactions).where(inReview).get()?.n ?? 0;

  const before = countInReview();
  db.update(transactions).set({ needsReview: false, ...USER_DECIDED }).where(and(inReview, not(isMissingCategory()))).run();
  touchDataUpdatedAt();
  const left = countInReview();
  return { accepted: before - left, left };
}

/**
 * Rows the rules left without a category, for AI suggestions: money out that waits for review, and
 * every such money-in row (imports do not flag those). Transfers and loan entries are never offered.
 */
export function getAiCandidates(): AiCandidate[] {
  return getDb()
    .select({
      id: transactions.id,
      direction: transactions.direction,
      kind: transactions.kind,
      source: transactions.source,
      counterpartyName: transactions.counterpartyName,
      rawDetails: transactions.rawDetails,
      remarks: transactions.remarks,
      note: transactions.note,
    })
    .from(transactions)
    .where(and(isMissingCategory(), or(eq(transactions.direction, 'in'), eq(transactions.needsReview, true))))
    .orderBy(desc(transactions.isoDate), desc(transactions.id))
    .all() as AiCandidate[];
}

/** The parts of a row the AI's answer was based on. */
const aiCandidateKey = (row: AiCandidate) =>
  JSON.stringify([row.direction, row.kind, row.counterpartyName, row.rawDetails, row.remarks, row.note]);

/**
 * Save one batch of AI suggestions as guesses to review, in one short transaction. Nothing is
 * learned until the user accepts a guess. A row that was sorted, linked to a loan, edited or deleted
 * since it was sent keeps what it has now. `openedDb` is `getDb()` from before the run: if the data
 * was reloaded since, ids may mean other rows, so nothing is saved. Returns how many rows changed.
 */
export function saveAiSuggestions(openedDb: FinanceDatabase, answers: readonly AiAnswer[]): number {
  const db = getDb();
  if (db !== openedDb) throw new DatabaseReplacedError('Your data was reloaded, so the suggestions stopped. Start again to continue.');
  assertWritable();

  const index = getCategoryIndex();
  const current = new Map(getAiCandidates().map((row) => [row.id, aiCandidateKey(row)]));
  const saved = db.transaction((tx) => {
    let count = 0;
    for (const { question, categoryId, subcategoryId } of answers) {
      const category = index.byId.get(categoryId);
      if (!category) continue; // deleted since the run started
      const ids = question.rows.filter((row) => current.get(row.id) === aiCandidateKey(row)).map((row) => row.id);
      if (ids.length === 0) continue;
      tx.update(transactions)
        .set({
          categoryId,
          subcategoryId: category.subcategories.some((sub) => sub.id === subcategoryId) ? subcategoryId : null,
          autoCategorized: true,
          needsReview: true,
        })
        .where(inArray(transactions.id, ids))
        .run();
      count += ids.length;
    }
    return count;
  });
  if (saved > 0) touchDataUpdatedAt();
  return saved;
}

/**
 * Add a category (or return the id of an existing one with the same name). New categories are
 * appended to the end of the list. Names are matched case-insensitively so we don't create
 * near-duplicates like "Food" and "food".
 */
export function addCategory(name: string, emoji?: string | null): number {
  const db = getDb();
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('Enter a category name');

  const all = db.select().from(categories).all();
  const existing = all.find(
    (c) => !c.isArchived && c.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (existing) return existing.id;

  const inserted = db
    .insert(categories)
    .values({ name: trimmed, emoji: (emoji ?? '').trim() || null, sortOrder: all.length })
    .returning({ id: categories.id })
    .all();
  touchDataUpdatedAt();
  return inserted[0].id;
}

/**
 * Add a sub-category under a category (or return an existing one's id). This is what makes
 * sub-categories "free text with suggestions": the user can type a new one while categorizing
 * and it's remembered under that category for next time.
 */
export function addSubcategory(categoryId: number, name: string): number {
  const db = getDb();
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('Enter a sub-category name');

  const subs = db.select().from(subcategories).where(eq(subcategories.categoryId, categoryId)).all();
  const existing = subs.find(
    (s) => !s.isArchived && s.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (existing) return existing.id;

  const inserted = db
    .insert(subcategories)
    .values({ categoryId, name: trimmed, sortOrder: subs.length })
    .returning({ id: subcategories.id })
    .all();
  touchDataUpdatedAt();
  return inserted[0].id;
}

// ---------------------------------------------------------------------------
// Managing the editable lists (Step 5): rename / delete / reorder.
//
// These four tables (categories, subcategories, payment_modes, people) share the
// same id/name/sort_order/is_archived shape, so the generic helpers below operate on
// whichever Drizzle table is passed in. "Delete" is history-safe: if any transaction still
// references the row we archive it (hide it) instead of dropping it; otherwise we hard-delete.
// ---------------------------------------------------------------------------

/** Count transactions matching a condition — used to decide delete-vs-archive. */
function txnCount(where: any): number {
  return getDb().select({ n: sql<number>`count(*)` }).from(transactions).where(where).get()?.n ?? 0;
}

/** Rename a row in any of the list tables. */
function renameRow(table: any, id: number, name: string): void {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('Enter a name');
  getDb().update(table).set({ name: trimmed }).where(eq(table.id, id)).run();
  touchDataUpdatedAt();
}

/** Persist a new order for a list from the full sequence of ids (as produced by a drag). */
function applyOrder(table: any, orderedIds: number[]): void {
  const db = getDb();
  orderedIds.forEach((id, pos) => db.update(table).set({ sortOrder: pos }).where(eq(table.id, id)).run());
  touchDataUpdatedAt();
}

/** Add a plain name-only list row (payment mode / person), reusing an existing match. */
function addRow(table: any, name: string): number {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('Enter a name');
  const db = getDb();
  const all = db.select({ id: table.id, name: table.name, isArchived: table.isArchived }).from(table).all() as {
    id: number;
    name: string;
    isArchived: boolean;
  }[];
  const existing = all.find((r) => !r.isArchived && r.name.trim().toLowerCase() === trimmed.toLowerCase());
  if (existing) return existing.id;
  const inserted = db.insert(table).values({ name: trimmed, sortOrder: all.length }).returning({ id: table.id }).all();
  touchDataUpdatedAt();
  return inserted[0].id;
}

// --- Categories ---
export const renameCategory = (id: number, name: string): void => renameRow(categories, id, name);
export const reorderCategories = (orderedIds: number[]): void => applyOrder(categories, orderedIds);

/** Change (or clear) a category's emoji. */
export function setCategoryEmoji(id: number, emoji: string | null): void {
  getDb().update(categories).set({ emoji: (emoji ?? '').trim() || null }).where(eq(categories.id, id)).run();
  touchDataUpdatedAt();
}

/** Delete a category: archive it if it (or its sub-categories) are still used, else hard-delete. */
export function deleteCategory(id: number): void {
  const db = getDb();
  touchDataUpdatedAt();
  const subIds = db.select({ id: subcategories.id }).from(subcategories).where(eq(subcategories.categoryId, id)).all().map((s) => s.id);
  const used =
    txnCount(eq(transactions.categoryId, id)) > 0 ||
    (subIds.length > 0 && txnCount(inArray(transactions.subcategoryId, subIds)) > 0);

  if (used) {
    db.update(categories).set({ isArchived: true }).where(eq(categories.id, id)).run();
    return;
  }
  db.delete(categoryRules).where(eq(categoryRules.categoryId, id)).run();
  db.delete(subcategories).where(eq(subcategories.categoryId, id)).run();
  db.delete(categories).where(eq(categories.id, id)).run();
}

// --- Sub-categories ---
export const renameSubcategory = (id: number, name: string): void => renameRow(subcategories, id, name);
/** `orderedIds` are the sub-categories of a single category, in their new order. */
export const reorderSubcategories = (orderedIds: number[]): void => applyOrder(subcategories, orderedIds);

export function deleteSubcategory(id: number): void {
  const db = getDb();
  touchDataUpdatedAt();
  if (txnCount(eq(transactions.subcategoryId, id)) > 0) {
    db.update(subcategories).set({ isArchived: true }).where(eq(subcategories.id, id)).run();
    return;
  }
  // Keep any learned rule but drop its now-gone sub-category.
  db.update(categoryRules).set({ subcategoryId: null }).where(eq(categoryRules.subcategoryId, id)).run();
  db.delete(subcategories).where(eq(subcategories.id, id)).run();
}

// --- Payment modes ---
export const addPaymentMode = (name: string): number => addRow(paymentModes, name);
export const renamePaymentMode = (id: number, name: string): void => renameRow(paymentModes, id, name);
export const reorderPaymentModes = (orderedIds: number[]): void => applyOrder(paymentModes, orderedIds);
export function deletePaymentMode(id: number): void {
  touchDataUpdatedAt();
  if (txnCount(eq(transactions.paymentModeId, id)) > 0) {
    getDb().update(paymentModes).set({ isArchived: true }).where(eq(paymentModes.id, id)).run();
    return;
  }
  getDb().delete(paymentModes).where(eq(paymentModes.id, id)).run();
}

// --- People ("For") ---
export const addPerson = (name: string): number => addRow(people, name);
export const renamePerson = (id: number, name: string): void => renameRow(people, id, name);
export const reorderPeople = (orderedIds: number[]): void => applyOrder(people, orderedIds);
export function deletePerson(id: number): void {
  touchDataUpdatedAt();
  const db = getDb();
  const loanRefs = db.select({ n: sql<number>`count(*)` }).from(loans).where(eq(loans.personId, id)).get()?.n ?? 0;
  // Archive (soft-delete) if the person is still referenced by any transaction OR loan — a hard delete
  // would orphan history or violate the loans→people foreign key.
  if (txnCount(eq(transactions.personId, id)) > 0 || loanRefs > 0) {
    db.update(people).set({ isArchived: true }).where(eq(people.id, id)).run();
    return;
  }
  db.delete(people).where(eq(people.id, id)).run();
}

/**
 * Set (or clear) a transaction's refund flag. A refund is money-in that's subtracted from Spent
 * (`netSpent = spent − refund`) rather than counted as income — flipping this moves the row between
 * the refund tally and ordinary income/spend in every live total. Only meaningful for money-in rows.
 */
export function setTransactionRefund(txnId: number, isRefund: boolean): void {
  getDb().update(transactions).set({ isRefund }).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/** A card credit's label doesn't change whether it counts as a spending offset. */
export function setCardCreditLabel(txnId: number, label: CardCreditLabel): void {
  const db = getDb();
  const row = db.select().from(transactions).where(eq(transactions.id, txnId)).get();
  if (!row || !cardCreditLabel(row) || !CARD_CREDIT_LABELS.includes(label)) {
    throw new Error('Choose a valid label for a credit from a card statement.');
  }
  db.update(transactions)
    .set({ cardCreditLabel: label === 'Received' ? null : label })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();
}

/** Set the destination on a self-transfer, without linking it to any statement. */
export function setCardPaymentDestination(txnId: number, key: string | null): void {
  const db = getDb();
  const row = db.select().from(transactions).where(eq(transactions.id, txnId)).get();
  if (!row || !canSetCardPaymentDestination(row)) {
    throw new Error('Mark this payment as a self-transfer before choosing a destination card.');
  }
  if (key !== null && key !== row.cardPaymentDestination &&
    !cardActivityOptions(cardAccountNamesQuery(db).all().map(({ accountName }) => accountName))
      .some((option) => option.key === key)) {
    throw new Error('Choose a card from an imported card statement.');
  }
  db.update(transactions).set({ cardPaymentDestination: key, ...USER_DECIDED }).where(eq(transactions.id, txnId)).run();
  touchDataUpdatedAt();
}

/**
 * Mark a transaction as a self-transfer (money moved between your own accounts) or undo that. A
 * self-transfer is `direction='self'`, which every total — the pure `analytics` functions AND the
 * SQL aggregates — excludes from Spent/Received. Marking preserves the original in/out direction in
 * `original_direction` so un-marking restores it exactly; it also clears the review flag (a
 * deliberate decision). The row keeps its category/note untouched, so a revert is fully lossless.
 */
export function setTransactionSelfTransfer(txnId: number, isSelf: boolean): void {
  const db = getDb();
  const row = db
    .select({ direction: transactions.direction, originalDirection: transactions.originalDirection })
    .from(transactions)
    .where(eq(transactions.id, txnId))
    .get();
  if (!row) return;

  if (isSelf) {
    if (row.direction === 'self') return; // already a self-transfer
    db.update(transactions)
      .set({ originalDirection: row.originalDirection ?? row.direction, direction: 'self', needsReview: false, ...USER_DECIDED })
      .where(eq(transactions.id, txnId))
      .run();
  } else {
    if (row.direction !== 'self') return; // not a self-transfer — nothing to undo
    db.update(transactions)
      .set({ direction: row.originalDirection ?? 'out', originalDirection: null, cardPaymentDestination: null, ...USER_DECIDED })
      .where(eq(transactions.id, txnId))
      .run();
  }
  touchDataUpdatedAt();
}

/** Remove a transaction's category (back to uncategorized) and clear its review flag. */
export function clearTransactionCategory(txnId: number): void {
  getDb()
    .update(transactions)
    .set({ categoryId: null, subcategoryId: null, autoCategorized: false, needsReview: false, ...USER_DECIDED })
    .where(eq(transactions.id, txnId))
    .run();
  touchDataUpdatedAt();
}

/** Delete a single transaction (hard delete). Leaves learned rules and lists intact. */
export function deleteTransaction(id: number): void {
  const db = getDb();
  db.delete(loanAllocations).where(eq(loanAllocations.txnId, id)).run(); // FK children first
  db.delete(transactions).where(eq(transactions.id, id)).run();
  touchDataUpdatedAt();
}

/** Remove all transactions + loans ("Delete all data" in Manage). Leaves learned rules and lists intact. */
export function clearAllTransactions(): void {
  const db = getDb();
  db.delete(loanAllocations).run(); // FK children of transactions + loans first
  db.delete(transactions).run();
  db.delete(loans).run();
  touchDataUpdatedAt();
}

/** Reset all user data to the app's initial reference lists after a final Drive snapshot. */
export function clearAllData(): void {
  const db = getDb();
  db.delete(loanAllocations).run();
  db.delete(transactions).run();
  db.delete(imports).run();
  db.delete(loans).run();
  db.delete(categoryRules).run();
  db.delete(subcategories).run();
  db.delete(categories).run();
  db.delete(paymentModes).run();
  db.delete(people).run();
  seedDatabase(db);
  deleteMeta(PENDING_IMPORT_KEY);
  touchDataUpdatedAt();
}
