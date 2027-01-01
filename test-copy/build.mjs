// Builds `test-site/`: the website with sign-in and Drive replaced by in-browser storage.
import { execSync } from 'node:child_process';
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const OUTPUT_DIR = `${REPO_ROOT}test-site`;

// The only outside services the test copy may call. Keep in step with `AI_HOSTS` in test-shim.js.
const AI_SERVICES = ['https://api.groq.com', 'https://generativelanguage.googleapis.com'];

const SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  `connect-src 'self' data: blob: ${AI_SERVICES.join(' ')}`,
  "worker-src 'self' blob:",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

function replaceOnce(html, pattern, replacement) {
  if (!pattern.test(html)) throw new Error(`index.html no longer matches ${pattern}. Update test-copy/build.mjs.`);
  return html.replace(pattern, replacement);
}

export async function buildTestCopy() {
  execSync('npm run build:web', {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    // These override any local .env file, so the test copy never points at the real services.
    env: {
      ...process.env,
      VITE_SUPABASE_URL: 'https://test.invalid',
      VITE_SUPABASE_ANON_KEY: 'test-copy-has-no-real-key',
      VITE_GOOGLE_CLIENT_ID: 'test-copy',
    },
  });
  rmSync(OUTPUT_DIR, { recursive: true, force: true });
  cpSync(`${REPO_ROOT}web/dist`, OUTPUT_DIR, { recursive: true });
  // `web/dist` now holds the test settings; remove it so it cannot be published by mistake.
  rmSync(`${REPO_ROOT}web/dist`, { recursive: true, force: true });
  for (const unused of ['_headers', 'privacy.html']) rmSync(`${OUTPUT_DIR}/${unused}`, { force: true });
  copyFileSync(`${REPO_ROOT}test-copy/test-shim.js`, `${OUTPUT_DIR}/test-shim.js`);
  const { module: sampleData } = await runnerImport(`${REPO_ROOT}test-copy/sample-data.ts`, { root: `${REPO_ROOT}web` });
  writeFileSync(`${OUTPUT_DIR}/sample.db`, await sampleData.createSampleFile());

  let html = readFileSync(`${OUTPUT_DIR}/index.html`, 'utf8');
  html = replaceOnce(html, /<meta name="google-site-verification"[^>]*>\s*/, '');
  html = replaceOnce(html, /<title>Finance Tracker<\/title>/, '<title>Finance Tracker (test copy)</title>');
  html = replaceOnce(
    html,
    /<meta charset="UTF-8" \/>/,
    `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${SECURITY_POLICY}" />\n    <script src="/test-shim.js"></script>`,
  );
  writeFileSync(`${OUTPUT_DIR}/index.html`, html);
}
