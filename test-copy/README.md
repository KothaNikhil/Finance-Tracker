# Test the website from a temporary link

Try a change on your phone or tablet without publishing it and without touching your real data.

From the repo root, on the branch you want to test:

```bash
npm ci
npm run test:link
```

Open the printed `trycloudflare.com` address. Press `Ctrl+C` to switch it off.

- Needs Node 22 and an internet connection.
- Sign-in and Google Drive are replaced by storage in your browser (`test-shim.js`). The page's
  security policy blocks requests to other servers, except Google Fonts and the two AI services.
- AI suggestions are real here. Add your own Groq or Gemini key in Settings. The key stays in that
  browser, and only the lines you tick are sent. "Erase test data" also deletes the key.
- Anyone who has the link can open the test app. They cannot see what you imported.
- Each new link starts empty. "Try sample data" loads made-up transactions (`sample-data.ts`), many
  without a category. "Use a copy of my data" loads a copy of `finance-live.db`.
- A branch made before this folder existed needs `main` merged into it first.
