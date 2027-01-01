// `npm run test:link`: builds the test copy, serves it here and opens a temporary public link.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { buildTestCopy, OUTPUT_DIR } from './build.mjs';

const PORT = 4321;
const HOST = '127.0.0.1';
const TUNNEL_PACKAGE = 'cloudflared@0.9.0';
const TUNNEL_DOMAIN = '.trycloudflare.com';
// `api.` is Cloudflare's own address; it shows up in error messages.
const LINK_PATTERN = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/;
const READY_PATTERN = /Registered tunnel connection/;
const START_TIMEOUT_MS = 120_000;
const LOG_LINES_ON_FAILURE = 20;
const IS_WINDOWS = process.platform === 'win32';

await buildTestCopy();

const server = await preview({
  root: fileURLToPath(new URL('../web', import.meta.url)),
  build: { outDir: OUTPUT_DIR },
  preview: { host: HOST, port: PORT, strictPort: true, allowedHosts: [TUNNEL_DOMAIN] },
});

console.log('\nOpening the public link. This can take a minute the first time...');
const tunnel = spawn(
  'npx',
  ['--yes', TUNNEL_PACKAGE, 'tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://${HOST}:${PORT}`],
  // Its own process group, so that stopping also reaches the programs `npx` starts.
  { stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WINDOWS, shell: IS_WINDOWS },
);

let log = '';
let announced = false;

function stopTunnel() {
  if (tunnel.pid === undefined) return;
  try {
    if (IS_WINDOWS) spawn('taskkill', ['/pid', String(tunnel.pid), '/t', '/f']);
    else process.kill(-tunnel.pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function fail(reason) {
  console.error(`\n${log.trim().split('\n').slice(-LOG_LINES_ON_FAILURE).join('\n')}`);
  console.error(`\nCould not open the test link: ${reason}`);
  stopTunnel();
  process.exit(1);
}

const startTimer = setTimeout(() => fail('it took too long. Check the internet connection and try again.'), START_TIMEOUT_MS);

function readTunnelOutput(chunk) {
  if (announced) return;
  log += chunk;
  const link = LINK_PATTERN.exec(log)?.[0];
  if (!link || !READY_PATTERN.test(log)) return;
  announced = true;
  clearTimeout(startTimer);
  console.log(`\nTest link: ${link}\n`);
  console.log('It works while this window stays open. Press Ctrl+C to switch it off.');
  console.log('Anyone who has the link can open the test app, so do not share it.');
}

tunnel.stdout.on('data', readTunnelOutput);
tunnel.stderr.on('data', readTunnelOutput);
tunnel.on('error', (error) => fail(error.message));
tunnel.on('exit', (code) => fail(`the link program stopped (code ${code}).`));

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopTunnel();
    server.httpServer.close();
    process.exit(0);
  });
}
