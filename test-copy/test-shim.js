// Test copy only. Stands in for sign-in and Google Drive so the website runs with data kept in
// this browser. It must load before the app's own scripts.
(() => {
  const DB_NAME = 'finance-tracker-test-copy';
  const STORE = 'files';
  const LIVE_FILE_NAME = 'finance-live.db';
  const FOLDER_NAME = 'Finance Tracker';
  const FOLDER_ID = 'test-folder';
  const SQLITE_HEADER = 'SQLite format 3\u0000';
  const SAMPLE_FILE_PATH = '/sample.db';
  const AI_HOSTS = ['api.groq.com', 'generativelanguage.googleapis.com'];
  const SESSION_SECONDS = 10 * 365 * 24 * 60 * 60;

  const now = () => new Date().toISOString();

  // --- storage ---------------------------------------------------------------------------------
  let opening = null;
  function openStore() {
    opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opening;
  }
  async function run(mode, action) {
    const db = await openStore();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
    });
  }
  const allFiles = () => run('readonly', (store) => store.getAll());
  const getFile = (id) => run('readonly', (store) => store.get(id));
  const putFile = (file) => run('readwrite', (store) => store.put(file));
  const removeFile = (id) => run('readwrite', (store) => store.delete(id));

  function newFile(name, mimeType, parents, bytes) {
    return { id: `test-${crypto.randomUUID()}`, name, mimeType, parents, bytes, version: 1, createdTime: now(), modifiedTime: now() };
  }
  const metadata = (file) => ({
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents,
    version: String(file.version),
    headRevisionId: `revision-${file.version}`,
    createdTime: file.createdTime,
    modifiedTime: file.modifiedTime,
    size: String(file.bytes?.byteLength ?? 0),
  });
  const json = (body, status = 200, headers = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const describe = (file) => json(metadata(file), 200, { etag: `"revision-${file.version}"` });

  // --- Drive -----------------------------------------------------------------------------------
  function matches(file, query) {
    const parent = /'([^']+)' in parents/.exec(query)?.[1];
    if (parent && !file.parents.includes(parent)) return false;
    const exact = /(?:^| )name='([^']+)'/.exec(query)?.[1];
    if (exact && file.name !== exact) return false;
    const partial = [...query.matchAll(/name contains '([^']+)'/g)].map((match) => match[1]);
    return partial.length === 0 || partial.some((part) => file.name.includes(part));
  }

  async function readBytes(body) {
    return new Uint8Array(await new Response(body).arrayBuffer());
  }

  function parseMultipart(bytes, contentType) {
    const boundary = /boundary=([^;]+)/.exec(contentType)?.[1];
    // latin1 keeps one character per byte, so positions in the text are positions in the bytes.
    const text = new TextDecoder('latin1').decode(bytes);
    const metaStart = text.indexOf('\r\n\r\n') + 4;
    const metaEnd = text.indexOf(`\r\n--${boundary}`, metaStart);
    const contentStart = text.indexOf('\r\n\r\n', metaEnd + 2) + 4;
    const contentEnd = text.lastIndexOf(`\r\n--${boundary}--`);
    return {
      meta: JSON.parse(new TextDecoder().decode(bytes.slice(metaStart, metaEnd))),
      content: bytes.slice(contentStart, contentEnd),
    };
  }

  async function drive(url, method, headers, body) {
    const isUpload = url.pathname.startsWith('/upload/');
    const id = url.pathname.split('/drive/v3/files')[1]?.replace(/^\//, '') ?? '';

    if (method === 'GET' && !id) {
      const query = url.searchParams.get('q') ?? '';
      if (query.includes(`name='${FOLDER_NAME}'`)) return json({ files: [{ id: FOLDER_ID, name: FOLDER_NAME }] });
      return json({ files: (await allFiles()).filter((file) => matches(file, query)).map(metadata) });
    }
    if (method === 'POST' && isUpload) {
      const { meta, content } = parseMultipart(await readBytes(body), headers.get('content-type') ?? '');
      const file = newFile(meta.name, meta.mimeType, meta.parents ?? [FOLDER_ID], content);
      await putFile(file);
      return describe(file);
    }
    if (method === 'POST') return json({ id: FOLDER_ID, name: FOLDER_NAME });

    const file = await getFile(id);
    if (method === 'DELETE') {
      await removeFile(id);
      return new Response(null, { status: 204 });
    }
    if (!file) return json({ error: 'File not found' }, 404);
    if (method === 'GET') {
      return url.searchParams.get('alt') === 'media'
        ? new Response(file.bytes, { headers: { 'Content-Type': file.mimeType, 'Content-Length': String(file.bytes.byteLength) } })
        : describe(file);
    }
    const updated = { ...file, bytes: await readBytes(body), version: file.version + 1, modifiedTime: now() };
    await putFile(updated);
    return describe(updated);
  }

  // --- network: only AI suggestions leave this browser -------------------------------------------
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), location.href);
    if (url.origin === location.origin || url.protocol === 'data:' || url.protocol === 'blob:') {
      return realFetch(input, init);
    }
    if (AI_HOSTS.includes(url.hostname)) return realFetch(input, init);
    if (url.hostname === 'www.googleapis.com') {
      return drive(url, init?.method ?? request?.method ?? 'GET', new Headers(init?.headers ?? request?.headers), init?.body);
    }
    if (url.pathname.endsWith('/auth/v1/logout')) return new Response(null, { status: 204 });
    return json({ error: 'Blocked in the test copy' }, 403);
  };

  // --- sign-in ---------------------------------------------------------------------------------
  const user = {
    id: '00000000-0000-4000-8000-000000000001',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'test-copy@example.invalid',
    app_metadata: { provider: 'google' },
    user_metadata: { email: 'test-copy@example.invalid', full_name: 'Test copy' },
    identities: [],
    created_at: now(),
  };
  const session = JSON.stringify({
    access_token: 'test-copy-access',
    refresh_token: 'test-copy-refresh',
    provider_token: 'test-copy-drive',
    token_type: 'bearer',
    expires_in: SESSION_SECONDS,
    expires_at: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
    user,
  });
  const getItem = Storage.prototype.getItem;
  Storage.prototype.getItem = function (key) {
    return /^sb-.*-auth-token$/.test(key) ? session : getItem.call(this, key);
  };
  window.google = {
    accounts: {
      oauth2: {
        initTokenClient: ({ callback }) => ({ requestAccessToken: () => callback({ access_token: 'test-copy-drive' }) }),
        revoke: (_token, done) => done(),
      },
    },
  };

  // --- the test copy bar -------------------------------------------------------------------------
  async function useDataCopy(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder('latin1').decode(bytes.slice(0, SQLITE_HEADER.length)) !== SQLITE_HEADER) {
      alert('That is not a Finance Tracker data file. Pick finance-live.db or a backup ending in .db.');
      return;
    }
    if (!confirm('Replace the test data in this browser with a copy of this file? Your original file is not changed.')) return;
    await replaceData(bytes);
  }

  async function useSampleData() {
    if (!confirm('Replace the test data in this browser with made-up sample transactions?')) return;
    const response = await realFetch(SAMPLE_FILE_PATH);
    if (!response.ok) throw new Error(`The server answered ${response.status}.`);
    await replaceData(new Uint8Array(await response.arrayBuffer()));
  }

  async function replaceData(bytes) {
    for (const stored of await allFiles()) await removeFile(stored.id);
    await putFile(newFile(LIVE_FILE_NAME, 'application/x-sqlite3', [FOLDER_ID], bytes));
    location.reload();
  }

  async function eraseTestData() {
    if (!confirm('Erase all data in this test copy?')) return;
    for (const stored of await allFiles()) await removeFile(stored.id);
    localStorage.clear();
    location.assign('/');
  }

  function element(tag, style, text) {
    const node = document.createElement(tag);
    node.style.cssText = style;
    if (text) node.textContent = text;
    return node;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const button = 'font:inherit;border:1px solid #7a5200;border-radius:999px;background:#fff;color:#3d2900;padding:6px 12px;';
    const bar = element('div', 'background:#ffe9b8;color:#3d2900;padding:8px 12px;font:13px/1.4 system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:8px;align-items:center;');
    bar.setAttribute('role', 'note');
    bar.append(element('span', 'flex:1 1 220px;', 'TEST COPY. Data stays in this browser, except text you choose to send to the AI. Your real data and Google Drive are not touched.'));

    const picker = element('input', 'display:none;');
    picker.type = 'file';
    picker.addEventListener('change', () => {
      const [file] = picker.files;
      if (file) useDataCopy(file).catch((error) => alert(`Could not load the file. ${error.message}`));
      picker.value = '';
    });
    const sample = element('button', button, 'Try sample data');
    sample.addEventListener('click', () => useSampleData().catch((error) => alert(`Could not load the sample. ${error.message}`)));
    const load = element('button', button, 'Use a copy of my data');
    load.addEventListener('click', () => picker.click());
    const erase = element('button', button, 'Erase test data');
    erase.addEventListener('click', () => eraseTestData().catch((error) => alert(`Could not erase. ${error.message}`)));

    bar.append(sample, load, erase, picker);
    document.body.prepend(bar);
  });
})();
