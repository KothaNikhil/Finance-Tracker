// Builds `test-site/`: the website with sign-in and Drive replaced by in-browser storage.
// Run from the repo root: node test-copy/build.mjs
import { execSync } from 'node:child_process';
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const OUTPUT = 'test-site';
const SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

function replaceOnce(html, pattern, replacement) {
  if (!pattern.test(html)) throw new Error(`index.html no longer matches ${pattern}`);
  return html.replace(pattern, replacement);
}

execSync('npm run build:web', {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_SUPABASE_URL: 'https://test.invalid',
    VITE_SUPABASE_ANON_KEY: 'test-copy-has-no-real-key',
    VITE_GOOGLE_CLIENT_ID: 'test-copy',
  },
});
rmSync(OUTPUT, { recursive: true, force: true });
cpSync('web/dist', OUTPUT, { recursive: true });
for (const unused of ['_headers', 'privacy.html']) rmSync(`${OUTPUT}/${unused}`);
copyFileSync('test-copy/test-shim.js', `${OUTPUT}/test-shim.js`);
writeFileSync(`${OUTPUT}/vercel.json`, `${JSON.stringify({ rewrites: [{ source: '/(.*)', destination: '/index.html' }] }, null, 2)}\n`);

let html = readFileSync(`${OUTPUT}/index.html`, 'utf8');
html = replaceOnce(html, /<meta name="google-site-verification"[^>]*>\s*/, '');
html = replaceOnce(html, /<title>Finance Tracker<\/title>/, '<title>Finance Tracker (test copy)</title>');
html = replaceOnce(
  html,
  /<meta charset="UTF-8" \/>/,
  `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${SECURITY_POLICY}" />\n    <script src="/test-shim.js"></script>`,
);
writeFileSync(`${OUTPUT}/index.html`, html);
