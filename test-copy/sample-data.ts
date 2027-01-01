// Made-up transactions for the test copy. Most have no matching rule, so AI suggestions have work to do.
import { getDb } from '@finance-tracker/core/db/runtime';
import { saveTransactions } from '@finance-tracker/core/db/repository';
import { seedDatabase } from '@finance-tracker/core/db/seed-database';
import type { NormalizedTxn } from '@finance-tracker/core/import/types';
import { createDatabase, useDatabase } from '../web/src/test-database';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PAISE_PER_RUPEE = 100;

type SampleRow = Pick<NormalizedTxn, 'direction' | 'kind' | 'source'> & { payee: string; rupees: number; note?: string };

const paid = (payee: string, rupees: number, note?: string): SampleRow => ({ payee, rupees, note, direction: 'out', kind: 'paid', source: 'phonepe' });
const sent = (payee: string, rupees: number, note?: string): SampleRow => ({ payee, rupees, note, direction: 'out', kind: 'sent', source: 'paytm' });
const received = (payee: string, rupees: number, note?: string): SampleRow => ({ payee, rupees, note, direction: 'in', kind: 'received', source: 'phonepe' });
const bankCredit = (payee: string, rupees: number): SampleRow => ({ payee, rupees, direction: 'in', kind: 'other', source: 'bank' });

/** Newest first, one per day. */
const ROWS: SampleRow[] = [
  paid('Sri Lakshmi Tiffins', 140),
  paid('Green Leaf Organic Farm Store', 420),
  sent('Rahul Verma', 300, 'court booking shuttle'),
  paid('Speedy Two Wheeler Garage 9876543210', 850, 'chain and brake pads'),
  paid('Zomato', 389),
  paid('City Kids Dental Care', 1200),
  received('Asha Rao', 650, 'movie tickets share'),
  paid('Anand Book and Pen Depot', 260, 'notebooks'),
  sent('Kiran Kumar', 2500, 'sofa repair'),
  paid('Bluebell Flower Boutique', 700, 'anniversary'),
  bankCredit('TEKNO SOFTWARE PAYROLL', 85000),
  paid('Highway Halt Family Dhaba', 960),
  paid('Blinkit', 512),
  sent('Meena Iyer', 400),
  paid('Sunrise Yoga Studio', 1500, 'monthly fee'),
  paid('Hill View Homestay Coorg', 4200),
  received('Vikram Shah', 1800, 'refund for cancelled trip'),
  paid('Sai Electricals and Hardware', 335, 'bulb and switch'),
  paid('Little Paws Pet Clinic', 900),
  paid('Ganesh Temple Trust', 501, 'archana'),
  paid('Netflix', 649),
  paid('QuickPark Mall Parking', 60),
  sent('Sanjay Gupta', 180, 'sugarcane juice'),
  paid('Urban Threads Tailors', 750, 'blouse stitching'),
];

function toTransaction(row: SampleRow, index: number): NormalizedTxn {
  return {
    isoDate: new Date(Date.now() - index * MS_PER_DAY).toISOString().slice(0, 10),
    time: null,
    paise: row.rupees * PAISE_PER_RUPEE,
    direction: row.direction,
    kind: row.kind,
    counterpartyName: row.payee,
    counterpartyVpa: null,
    accountName: 'Sample Bank - 01',
    rawDetails: row.payee,
    rawTag: null,
    remarks: row.note ?? null,
    sourceRef: null,
    orderId: null,
    source: row.source,
    dedupeKey: `sample-${index}`,
  };
}

export async function createSampleFile(): Promise<Uint8Array> {
  const { raw, db } = await createDatabase();
  useDatabase(db);
  seedDatabase(getDb());
  saveTransactions(ROWS.map(toTransaction));
  const bytes = raw.export();
  raw.close();
  return bytes;
}
