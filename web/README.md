# Finance Tracker web

The web app is a separate Vite + React application. It keeps SQLite in `sql.js` memory only and
uses the shared `@finance-tracker/core` schema, migrations, repository, and sync engine.

## Run locally

```powershell
npm install
npm run dev --workspace web
```

Open `http://localhost:5173`. The app uses the existing public Supabase URL/key and Google web
client ID from the mobile app; `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and
`VITE_GOOGLE_CLIENT_ID` can override them for another development project. Never add an OAuth client
secret to the frontend.

## Google/Supabase console setup

Before sign-in can complete, enable Google as a Supabase OAuth provider, add
`http://localhost:5173` as a Supabase redirect URL and Google authorized JavaScript origin, and
enable the Google Drive API on the same Google Cloud project used by the phone app. The web app
requests only the `drive.file` scope. Add the production origin to both consoles before
deployment. Publishing steps are in `docs/BUILD.md` ("Publish the website").

The SQLite database and financial rows are held only in the current page's memory. Sign-out closes
and clears that database; only the Supabase authentication session is persisted by the auth SDK.
The phone keeps its own offline SQLite copy and now syncs with the same `finance-live.db` file.
Only one device edits at a time. An edit lock (`finance-session.json` on Drive) names the device
that is editing; opening a second device asks **Take over** or **View only**. In view only nothing
is editable. The website is also read-only while offline. Every upload checks the lock and the Drive
revision first. See `docs/WEB_PLAN.md` §2.1a.

## Tests

```powershell
npm run test --workspace web       # unit tests (vitest)
npm run test:e2e --workspace web   # Playwright, starts the dev server on port 4173
```

CI (`.github/workflows/ci.yml`) runs both on every pull request, plus the typecheck, the core and
mobile unit tests, and the web build.

The e2e tests never reach Google Drive or Supabase. `e2e/fixtures.ts` provides:

- `test` and `expect`: import them from `./fixtures`, not `@playwright/test`. This `test` serves the
  Material Symbols font from the `material-symbols` dev dependency and blocks other Google Fonts, so no
  test needs the network. A test that checks Google's own font response sets
  `test.use({ googleFonts: true })`.
- `seedFakeSession(page)`: a signed-in Supabase session and Google token client.
- `mockDrive(page, bytes, { lockHeldByPhone })`: a fake Drive that keeps the live file, snapshots and
  the `finance-session.json` edit lock in memory. It returns what it saw (`liveUploads`,
  `snapshotNames`, `lock()`) and can simulate another device saving (`saveFromAnotherDevice()`).
- `mockAi(page, { dailyLimitAfter })`: a fake Groq and Gemini. It returns every request it saw. Use it with
  `createUnsortedDatabase(extra)`, which holds rows the rules cannot sort.
- `createSampleDatabase()` / `createDatabaseWithTransactions(n)` to build the starting file, and
  `queryScalar(bytes, sql)` to check an uploaded file.

`e2e/accessibility.spec.ts` runs axe on every page at desktop and phone widths. Colour contrast is
left out on purpose.

## Accessibility conventions

- Every `aria-modal` dialog calls `useModalFocus(ref, onEscape?)` from `src/focus.ts`: focus moves
  in on open, Tab stays inside, and focus returns to the opener on close. `DetailPanel` uses the same
  hook through `<ModalFocus>` below 1200px, where it overlays the page.
- Prefer names from visible text. Add context for screen readers with a `.sr-only` span instead of an
  `aria-label` that replaces the visible text.
- `useMediaQuery` and the shared breakpoints (`PHONE_MEDIA`, `PANEL_OVERLAY_MEDIA`) live in
  `src/feature-utils.ts`.

## Icons

Render icons only with `<Icon name="…" />` from `src/shell.tsx`. Its `name` must be one of
`ICON_NAMES` in `src/icon-names.ts`. To use a new icon, add its Material Symbols name there.
The build (`materialSymbolsSubset` in `vite.config.ts`) asks Google Fonts for only those glyphs,
about 29 KB instead of the 1.1 MB full font. `src/icon-names.test.ts` rejects hand-written
`<span className="ms">` icons, and `e2e/icons.spec.ts` fails if an icon on a page is drawn as text.

## Performance notes

- Measure speed on `vite build` output (`npx vite preview`), not the dev server. React's
  development checks make the dev server several times slower.
- Heavy, rarely used code is loaded on demand: the Excel export (`export-workbook.ts`) loads when
  you click Export.
- `saveImportBatch` saves in steps of `IMPORT_STEP_ROWS` and takes `{ onProgress, pause }`; the Import
  page passes `yieldToBrowser` (`src/feature-utils.ts`) so the page keeps painting.
- Any write that pauses between steps must run inside `runBulkWrite` (`@finance-tracker/core/db/runtime`).
  While one runs, `App` does not upload the file (it saves when the write ends), closing the tab warns,
  sign-out waits, and a second bulk write is refused.
