# Finance Tracker: guide for coding agents

Read this first. It is a map, not a copy of the docs. Update it in the same PR when you add a
module, change a convention, or fix something listed under "Out of date".

## What the app is

A personal money tracker for Indian bank, card and UPI statements. It imports statements, sorts
spending into categories, and tracks informal loans. There is a phone app and a website. There is no
backend of our own: both apps share one SQLite file, `finance-live.db`, in the user's Google Drive.

## Folder map

npm workspaces: `packages/*`, `mobile`, `web`.

| Path | What it is |
|---|---|
| `packages/core/src/` | Shared logic in plain TypeScript. No React, React Native or browser code. |
| `├ db/` | Schema, migrations, `repository.ts` (all writes), `queries/`, `runtime.ts` (guards) |
| `├ import/` | Statement adapters (`adapters/`, registered in `formats.ts`), dedupe, PDF decrypt |
| `├ ai/` | AI category suggestions: providers, client, text cleaning, batches (website only so far) |
| `├ sync/`, `drive/`, `backup/` | Sync engine, edit lock, Drive file rules, snapshots |
| `└ domain/`, `categorize/`, `analytics/`, `lending/`, `export/` | Money and dates, rules, totals, loans, Excel |
| `web/src/` | Website: Vite, React 19, React Router, sql.js (database in memory). One `*Page.tsx` and `.css` per page |
| `web/e2e/` | Playwright tests and the fake Google Drive |
| `test-copy/` | Throwaway copy of the website for testing on a phone. See its `README.md` |
| `mobile/src/` | Expo SDK 57 app. `app/` screens, `components/`, `services/` (SQLite, Drive, auth) |
| `ui-mocks/`, `docs/design/` | Approved designs. `web/src/styles.css` is ported from `ui-mocks/` |

- Phone screen files have old names: `reports.tsx` is Activity and `explore.tsx` is Settings.
- Imports: the website uses `@finance-tracker/core/...`, the phone uses `@/core/...`. Same code.
- For phone work, also read `mobile/CLAUDE.md` (categorization rules) and `mobile/AGENTS.md`.

## Commands (from the repo root)

| Task | Command |
|---|---|
| Install | `npm install` |
| Run the website | `npm run dev --workspace web` (http://localhost:5173) |
| Run the phone app | `npm run android --workspace mobile` (or `ios`, `start`) |
| Typecheck, both apps | `npm run typecheck` |
| Lint (phone only) | `npm run lint --workspace mobile` |
| Unit tests, core and phone (Jest) | `npm test`, or one: `npm test -- money` |
| Unit tests, website (Vitest) | `npm run test:web` |
| Build the website | `npm run build:web` (output `web/dist`) |
| Preview the build | `cd web && npx vite preview` |
| End-to-end tests | `npm run test:e2e --workspace web` |
| Temporary test link for a phone | `npm run test:link` (output `test-site/`, not committed) |

- First e2e run: `cd web && npx playwright install chromium`.
- CI (`ci.yml`) runs typecheck, lint, all tests and the web build on every PR and push to `main`.
- Do not run `npm run reset-project` in `mobile/`. It is Expo template code that moves the app away.
- Add packages with npm 11 (`npx -y npm@11 install ...`). npm 10 drops `libc` lines from the lockfile.
  If it rewrites thousands of lockfile lines, keep only the new package's entry and check it with `npm ci`.

## Rules that are easy to break

**Money and data**
- Store money as whole paise (integers). Use the helpers in `core/domain/money.ts`.
- Schema changes go in `core/db/schema.ts` and `migrations.ts`, with a higher
  `CURRENT_SCHEMA_VERSION`. An app that is older than the file refuses to open it, so plan to release
  both apps. Phone restore and Drive save also refuse a newer file (`assertSupportedSchemaVersion`,
  `sqliteFileSchemaVersion`). Phone builds older than this guard drop new columns, so update every
  phone before the website writes a newer schema (`docs/BUILD.md`).
- Default categories and payment modes live in `core/db/seed.ts`. They are added only when a file has
  no categories: a new file, or after "Delete all data". People start empty. Changing the defaults
  never changes an existing list. `categorize/rules.ts` uses these names, so rename in both places.
- Never commit real statements. `Refernce sample data/` (spelled that way) is ignored by git.
- Card bill payments are ordinary self-transfers with an optional card destination, never a new
  statement link. `import/card-payments.ts` projects the same classification in preview and save
  after dedupe. `analytics/card-activity.ts` handles card identity, labels and Activity scope.
- The same payment can arrive from two files. `shareCardPaymentEvidence` covers one batch;
  `cardPaymentFromDuplicate` covers later imports, but only while `card_payment_undecided` is set.
  Any repository write that records a user's choice about such a row must spread `USER_DECIDED`.
- A chosen card is stored as `account:<statement name>`. `axis:<last4>` comes only from a bank
  description and matches only while one card has that number. Match with `destinationKeys`.
- Card credit labels do not change `isRefund`, which still controls the spending offset. Keep
  legacy links read-only and preserve the original counting flags on old rows. A card credit keeps
  its counting chips (self-transfer, offset, Money lent); a loan decides how much of it counts.
- A card payment choice made on the import preview also applies to a row that became a duplicate
  before Save: pass the duplicates through the same override before reconciling them.
- Chosen behaviour, keep it: reverting a later import keeps the self-transfer mark it added to an
  earlier row, and a statement with no readable card name groups with the only named card that has
  its last four digits.
- A card view export (`cardView`) has Spent, Received (card credits) and Net spent, like Activity.
- Chosen behaviour, keep it: "Also apply to N other rows" in the website's category pickers (Import and
 Activity) starts unticked.

**Statement files**
- CSV files go through `parseXlsxBytes` too. It keeps every CSV cell as text, so adapters see dates
 and UTR numbers exactly as printed. Do not read a CSV with plain `XLSX.read`.
- UPI rows match across Paytm, PhonePe and bank files by UTR (`sourceRef`). The first file imported
 owns the row. PhonePe gives only the last 4 digits, so its account name is `Account ••1234`.
- A refund can share its payment's UTR. `partitionDuplicates` (`import/dedupe.ts`) keeps both when the
 sides are opposite and the account matches or the wording says refund. The second one's key ends in
 `:in` or `:out`. Opposite sides on two accounts are still one own-account transfer. Save the rows it
 returns, not the parsed ones, because their keys can differ.

**View only (edit lock)**
- One device edits at a time. Others are view only.
- Write data only through `getDb()`. Its handle throws `ReadOnlyError` in view only.
- For a write that does not use `getDb()`, call `assertWritable()` first.
- `withoutViewOnlyGuard` is only for undoing this device's own half-finished write.
- Edit controls must also be disabled in view only, on both apps.

**Bulk writes**
- A write that pauses between steps must run inside `runBulkWrite` (`core/db/runtime.ts`). It stops
  autosave from uploading half an import.
- After each pause, check that `getDb()` still returns the same database. `saveImportBatch` in
  `core/db/repository.ts` is the example to follow.

**AI suggestions** (`core/ai/`)
- Never switch provider automatically, whatever fails. A provider is only settings in `providers.ts`.
- Never send amounts, dates, account names, UPI IDs or numbers of 4+ digits. All text goes through
  `cleanForAi`, and the dialog must show the exact text before it is sent.
- A new UPI app importer must be added to `UPI_APP_SOURCES` in `suggest.ts`, or the names of people who
  paid the user are sent.
- `runSuggestions` itself checks the key and the Gemini "I understand" tick, not only the button.
- "Accept all" (`acceptAllReviews`) leaves rows that are missing a category in review, on both apps.
- Suggestions are saved with `saveAiSuggestions` as "Needs review" and teach no rule until accepted.
- Choices on money-in rows are learned as `in_*` rules, for money in only (`mobile/CLAUDE.md`).
- Settings logic is shared in `settings.ts`, and run wording in `summary.ts`. Each app only adds storage:
  `web/src/ai-settings.ts` (browser) and `mobile/src/services/ai-settings.ts` (phone secure storage).
- Sign-out deletes the keys. On the phone this is in `use-auth.tsx`, on the `SIGNED_OUT` event only,
  because a session can also be missing when the phone is offline.
- Phone: in `suggest-categories-sheet.tsx`, take `getDb` from `@/core/db/runtime`, not from
  `services/db/database`. `saveAiSuggestions` compares the two handles and refuses a different one.
- `mobile/plugins/with-key-backup-rules.js` keeps the keys out of Android's own backup. Do not turn on
  `configureAndroidBackup` instead: it would also drop the app's database from that backup.
- Never call a real provider from a test. Use the fake `fetch` in core, or `mockAi` in e2e tests.

**Website storage**
- Do not save financial data in the browser. It lives in memory only. `localStorage` is fine for
  display settings such as the theme, and for the user's own AI keys (`web/src/ai-settings.ts`), which
  sign-out must delete. Never put those keys in the database, Drive, exports or logs.
- The one exception is `test-copy/`, which keeps test data in the browser and is never deployed. Its
  `test-shim.js` imitates sign-in and Drive: update it when either changes in `web/`.
  It may call only the two AI services. A new provider must be added to `build.mjs` and the shim.
- Do not put secrets in `web/`. The Supabase key and Google client ID there are public by design.
- If you add a service that receives user data, update `web/public/privacy.html`.
- Keep the `google-site-verification` tag in `web/index.html`. Google uses it to confirm ownership.

**Icons**
- Use only `<Icon name="..." />` from `web/src/shell.tsx`.
- Add new names to `ICON_NAMES` in `web/src/icon-names.ts`. The font contains only those icons.

**Accessibility**
- Every modal dialog uses `useModalFocus` from `web/src/focus.ts`.
- Prefer visible text for names. Add extra words with `.sr-only`, not an `aria-label` that replaces them.

**Performance**
- Measure on a production build (`vite preview`), never the dev server. Test with 10,000 rows.
- Keep heavy, rarely used code behind `import()`, like `export-workbook.ts`.

## Test setup

- Core and phone tests sit in `__tests__/` folders. Jest in `mobile/` runs both.
- Website unit tests sit next to the code as `web/src/*.test.ts`.
- In e2e tests, import `test` and `expect` from `./fixtures`, not from `@playwright/test`.
- `web/e2e/fixtures.ts` fakes sign-in (`seedFakeSession`), Drive (`mockDrive`) and the AI providers
  (`mockAi`), and builds sample databases. Tests never reach the real services.
- `accessibility.spec.ts` runs axe on every page. Colour contrast is left out on purpose.

## Deploy the website

- Live at https://fin-tracker-web.pages.dev (Cloudflare Pages).
- Merging to `main` does not publish. Run GitHub Actions > "Deploy web" on `main`.
- The project name is `PAGES_PROJECT_NAME` in `.github/workflows/deploy-web.yml`. If the address
  changes, update Supabase redirect URLs (no slash at the end) and the Google OAuth client and
  branding pages too.
- Setup and rollback steps: `docs/BUILD.md`, "Publish the website".

## Longer docs

- `README.md`: features, supported statements, troubleshooting
- `docs/Requirements.md`: product requirements
- `docs/WEB_PLAN.md`: website design, sync and edit lock (§2.1a), open work
- `docs/BUILD.md`: Android, iOS and web builds, icons, publishing
- `web/README.md`: web tests, accessibility, icons and performance in detail

## Out of date (checked 2026-12-22)

Trust the code over these. Delete a line once it is fixed.

- `docs/WEB_PLAN.md`: lists Tailwind, but the site uses plain CSS. The §2 diagram shows an `If-Match` upload, but Drive v3 does not support that.
- `packages/core/src/README.md`: lists `aggregate/` (now `analytics/`), leaves out newer folders, and
  calls the website a future idea.
- `mobile/README.md`: still the Expo starter text.
- `ios-build.yml`: last run in August 2026, before the move to workspaces. It may need fixes.
