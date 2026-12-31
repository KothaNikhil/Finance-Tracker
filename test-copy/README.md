# Test the website from a temporary link

Try a change on your phone without publishing it and without touching your real data.

From the repo root, on the branch you want to test:

```bash
npm ci
npm run test:link
```

Open the printed `trycloudflare.com` address. Press `Ctrl+C` to switch it off.

- Needs Node 22 and an internet connection.
- Sign-in and Google Drive are replaced by storage in your browser (`test-shim.js`). The page's
  security policy blocks requests to other servers, except Google Fonts. So AI suggestions cannot run
  here; test them with `npm run dev --workspace web`.
- Anyone who has the link can open the test app. They cannot see what you imported.
- Each new link starts empty. Use "Use a copy of my data" to load a copy of `finance-live.db`.
- A branch made before this folder existed needs `main` merged into it first.
