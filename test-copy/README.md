# Test copy of the website (do not merge)

`test-site/` is the built website with sign-in and Google Drive replaced by storage in the browser
(`test-shim.js`). Its security policy blocks requests to other servers, except Google Fonts.

Rebuild from the repo root with `node test-copy/build.mjs`, then publish `test-site/` privately.
