import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FinanceDatabase } from '@finance-tracker/core/db/runtime';
import { categories, paymentModes, people, subcategories } from '@finance-tracker/core/db/schema';
import { SEED_CATEGORIES, SEED_PAYMENT_MODES } from '@finance-tracker/core/db/seed';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import { createDatabase } from './test-database';

let raw: SqlJsDatabase;
let db: FinanceDatabase;

const lists = () => ({
  categories: db.select().from(categories).all(),
  subcategories: db.select().from(subcategories).all(),
  paymentModes: db.select().from(paymentModes).all(),
  people: db.select().from(people).all(),
});

beforeEach(async () => {
  ({ raw, db } = await createDatabase());
});

afterEach(() => raw.close());

describe('seedDatabase', () => {
  it('gives a new file the default lists and no people', () => {
    seedDatabase(db);

    const seeded = lists();
    expect(seeded.categories.map((row) => row.name)).toEqual(SEED_CATEGORIES.map((row) => row.name));
    expect(seeded.subcategories.map((row) => row.name)).toEqual(SEED_CATEGORIES.flatMap((row) => row.subcategories));
    expect(seeded.paymentModes.map((row) => row.name)).toEqual(SEED_PAYMENT_MODES);
    expect(seeded.people).toEqual([]);
  });

  it('leaves the lists of an existing file unchanged', () => {
    const [{ id: categoryId }] = db.insert(categories).values({ name: 'Pets' }).returning({ id: categories.id }).all();
    db.insert(subcategories).values({ categoryId, name: 'Vet' }).run();
    db.insert(people).values({ name: 'Asha' }).run();
    const before = lists();

    seedDatabase(db);

    expect(lists()).toEqual(before);
  });
});
