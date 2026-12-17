const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const archiver = require('archiver');
/* global describe, beforeAll, afterAll, it, expect */

const scripts = require('../cli/core/sync/scripts');
const sites = require('../cli/core/sync/sites');
const sync = require('../cli/core/sync');
const { readZipEntries, extractZip } = require('../cli/core/sync/zip');
const jobs = require('../cli/commands/ui/jobs');
const { createServer } = require('../cli/commands/ui/server');

const CODE_FIELD = { script: 'scriptCode', site: 'siteCode', cob: 'modelName', customfield: 'objectAssigned', plugin: 'pluginCode', virtualtour: 'virtualTourCode' };

// A tiny stand-in for the platform: /v2/<model> list, get, create, patch; /v2/file and a zip.
function mockPlatform() {
  const db = {};
  const calls = [];
  let seq = 0;
  const zips = {};
  const logs = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const ct = req.headers['content-type'] || '';
      const body = ct.includes('json') && raw.length ? JSON.parse(raw.toString()) : null;
      calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, multipart: ct.includes('multipart') });
      const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      let m;
      // A manual run, by _id: it answers 200 even when the script fails, and stores a log line.
      if (req.method === 'GET' && url.pathname === '/v2/script/run') {
        const s = [...(db.script || new Map()).values()].find((d) => d._id === url.searchParams.get('scriptId'));
        if (!s) return json(404, { error: 'Script not found' });
        const query = Object.fromEntries([...url.searchParams].filter(([k]) => k !== 'scriptId'));
        seq += 1;
        logs.unshift({ _id: `log${seq}`, createdAt: '2026-12-17T12:00:00.000Z', status: 'info', message: `ran with ${JSON.stringify(query)}`, meta: { scriptId: s._id, eventName: 'ApiRun' } });
        if (query.fail) return json(200, { output: null, error: 'Boom', errorStack: 'Error: Boom\n    at line 3', timeMs: 5 });
        return json(200, { output: { ok: true, query, ...(query.leak ? { auth: req.headers.authorization } : {}) }, error: null, timeMs: 7 });
      }
      if (req.method === 'GET' && url.pathname === '/v2/log') return json(200, { data: logs.slice(0, Number(url.searchParams.get('limit')) || 100) });
      if ((m = /^\/files\/(.+)\.zip$/.exec(url.pathname))) { res.writeHead(200, { 'content-type': 'application/zip' }); return res.end(zips[m[1]]); }
      if ((m = /^\/v2\/file\/([^/]+)$/.exec(url.pathname))) return json(200, { _id: m[1], fileName: 'dist.zip', url: `${server.base}/files/${m[1]}.zip` });
      if ((m = /^\/v2\/([a-z]+)(?:\/([^/]+))?$/.exec(url.pathname))) {
        const model = m[1];
        const id = m[2] ? decodeURIComponent(m[2]) : null;
        const key = CODE_FIELD[model];
        if (!key) return json(404, { error: 'no model' });
        db[model] = db[model] || new Map();
        const col = db[model];
        const find = (x) => [...col.values()].find((d) => d._id === x || d[key] === x) || null;
        if (req.method === 'GET' && !id) return json(200, { data: [...col.values()], pagination: { count: col.size } });
        if (req.method === 'GET') { const d = find(id); return d ? json(200, d) : json(404, { error: 'not found' }); }
        if (req.method === 'POST') { seq += 1; const d = { _id: `id${seq}`, ...body }; col.set(d[key], d); return json(201, d); }
        if (req.method === 'PATCH') {
          const d = find(id);
          if (!d) return json(404, { error: 'not found' });
          Object.assign(d, ct.includes('multipart') ? { package: 'pkg-up' } : body);
          return json(200, d);
        }
      }
      json(404, { error: 'not found' });
    });
  });
  return {
    db, calls, zips, logs, server,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { server.base = `http://127.0.0.1:${server.address().port}`; resolve(server.base); })),
    stop: () => new Promise((resolve) => server.close(resolve)),
    seed: (model, doc) => { seq += 1; db[model] = db[model] || new Map(); const d = { _id: `id${seq}`, ...doc }; db[model].set(d[CODE_FIELD[model]], d); return d; },
  };
}

function zipFolder(dir) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const archive = archiver('zip');
    archive.on('data', (c) => chunks.push(c));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
    archive.directory(dir, false);
    archive.finalize();
  });
}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const DOMAIN = 'dev9.prolibu.com';

describe('sync modules', () => {
  let root;
  let mock;
  let ctx;
  let lines;
  const log = (l) => lines.push(l);

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-sync-'));
    mock = mockPlatform();
    const base = await mock.start();
    ctx = { rootDir: root, domain: DOMAIN, apiKey: 'k', baseUrl: base, restartWait: { initial: 10, interval: 20, max: 300 } };
    const acc = path.join(root, 'accounts', DOMAIN);
    write(path.join(acc, 'scripts', 'hook-a', 'index.js'), 'const x = require("./lib/x"); output = x();\n');
    write(path.join(acc, 'scripts', 'hook-a', 'lib', 'x.js'), 'module.exports = () => 42;\n');
    write(path.join(acc, 'scripts', 'hook-a', 'config.json'), JSON.stringify({ variables: [{ key: 'A', value: '1' }], lifecycleHooks: ['Contact'] }));
    write(path.join(acc, 'scripts', 'hook-a', 'README.md'), '# hook a\n');
    mock.seed('script', { scriptCode: 'hook-a', scriptName: 'hook-a', active: true, lifecycleHooks: ['Contact'], code: '// on the platform' });
    mock.seed('script', { scriptCode: 'hook-b-dev', scriptName: 'hook-b', active: false, lifecycleHooks: ['Deal'], variables: [{ key: 'B' }], readme: '# b', code: '// bundled b', git: { repositoryUrl: 'https://x/y.git' } });
    write(path.join(acc, 'sites', 'portal', 'public', 'index.html'), '<h1>portal</h1>');
    write(path.join(acc, 'sites', 'portal', 'config.json'), JSON.stringify({ siteType: 'SPA' }));
    const pkgDir = path.join(root, 'pkg');
    write(path.join(pkgDir, 'index.html'), '<h1>landing</h1>');
    write(path.join(pkgDir, 'css', 'style.css'), 'body{}');
    mock.zips.file1 = await zipFolder(pkgDir);
    mock.seed('site', { siteCode: 'landing', siteName: 'Landing', siteType: 'Static', active: true, package: 'file1' });
    // Legacy naming an older CLI left on real accounts: it must read as a site of its own.
    mock.seed('site', { siteCode: 'portal-dev', siteName: 'portal - Dev', siteType: 'SPA', active: true });
    lines = [];
  });

  afterAll(async () => {
    await mock.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reads and extracts a zip', () => {
    const entries = readZipEntries(mock.zips.file1);
    expect(entries.map((e) => e.rel)).toEqual(['css/style.css', 'index.html']);
    const out = path.join(root, 'unz');
    expect(extractZip(mock.zips.file1, out)).toBe(2);
    expect(fs.readFileSync(path.join(out, 'css', 'style.css'), 'utf8')).toBe('body{}');
  });

  it('compares scripts by name: one folder, one record', async () => {
    const r = await scripts.compare(ctx);
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    // hook-b-dev is its own record, not a copy paired with some hook-b.
    expect(Object.keys(by)).toEqual(['hook-a', 'hook-b-dev']);
    expect(by['hook-a'].local.detail).toContain('hooks: Contact');
    expect(by['hook-a'].remote.code).toBe('hook-a');
    expect(by['hook-b-dev'].local).toBeNull();
    expect(by['hook-b-dev'].remote.detail).toContain('inactive');
  });

  it('pushes a script: bundles it and patches the record named after the folder', async () => {
    mock.calls.length = 0;
    const r = await scripts.push(ctx, { names: ['hook-a'], log });
    expect(r).toEqual({ ok: 1, failed: 0 });
    const bundle = fs.readFileSync(path.join(root, 'accounts', DOMAIN, 'scripts', 'hook-a', 'dist', 'bundle.js'), 'utf8');
    expect(bundle).toContain('42');
    // hook-a already exists on the platform, so it is patched and never re-created.
    expect(mock.calls.some((c) => c.method === 'POST' && c.path === '/v2/script')).toBe(false);
    const patched = mock.calls.filter((c) => c.method === 'PATCH' && c.path === '/v2/script/hook-a').map((c) => Object.keys(c.body)[0]);
    expect(patched).toEqual(['variables', 'lifecycleHooks', 'readme', 'code']);
    expect(mock.db.script.get('hook-a').readme).toBe('# hook a\n');
    expect(mock.db.script.get('hook-a').code).toBe(bundle);
    expect(lines.join('\n')).toContain('✓ hook-a pushed');
  });

  it('pulls a script into a new folder from the bundled code', async () => {
    const r = await scripts.pull(ctx, { names: ['hook-b-dev'], log });
    expect(r).toEqual({ ok: 1, failed: 0 });
    const dir = path.join(root, 'accounts', DOMAIN, 'scripts', 'hook-b-dev');
    expect(fs.readFileSync(path.join(dir, 'index.js'), 'utf8')).toBe('// bundled b');
    expect(fs.readFileSync(path.join(dir, 'dist', 'bundle.js'), 'utf8')).toBe('// bundled b');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))).toEqual({ variables: [{ key: 'B' }], lifecycleHooks: ['Deal'], readme: '# b', git: { repositoryUrl: 'https://x/y.git' } });
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('# b');
    // Pulling again keeps the existing index.js.
    fs.writeFileSync(path.join(dir, 'index.js'), '// mine');
    await scripts.pull(ctx, { names: ['hook-b-dev'], log });
    expect(fs.readFileSync(path.join(dir, 'index.js'), 'utf8')).toBe('// mine');
    expect((await scripts.pull(ctx, { names: ['nope'], log })).failed).toBe(1);
  });

  it('pulls every script on the platform when no names are given', async () => {
    const r = await scripts.pull(ctx, { log });
    expect(r.ok).toBe(2);
    expect(fs.existsSync(path.join(root, 'accounts', DOMAIN, 'scripts', 'hook-a', 'dist', 'bundle.js'))).toBe(true);
  });

  it('compares and pulls sites, writing the published package into public/', async () => {
    const r = await sites.compare(ctx);
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    expect(Object.keys(by)).toEqual(['landing', 'portal', 'portal-dev']);
    expect(by.landing.remote.published).toBe(true);
    expect(by.portal.remote).toBeNull();
    expect(by['portal-dev'].remote.detail).toContain('no package');
    const p = await sites.pull(ctx, { names: ['landing'], log });
    expect(p).toEqual({ ok: 1, failed: 0 });
    const dir = path.join(root, 'accounts', DOMAIN, 'sites', 'landing');
    expect(fs.readFileSync(path.join(dir, 'public', 'css', 'style.css'), 'utf8')).toBe('body{}');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).siteType).toBe('Static');
    expect((await sites.pull(ctx, { names: ['portal-dev'], log })).failed).toBe(1);
    expect(lines.join('\n')).toContain('has no published package');
  });

  it('pushes a site: creates the record named after the folder, then the zipped package', async () => {
    mock.calls.length = 0;
    const r = await sites.push(ctx, { names: ['portal'], log });
    expect(r).toEqual({ ok: 1, failed: 0 });
    expect(mock.calls.some((c) => c.method === 'POST' && c.path === '/v2/site' && c.body.siteCode === 'portal')).toBe(true);
    const pkg = mock.calls.find((c) => c.method === 'PATCH' && c.path === '/v2/site/portal' && c.multipart);
    expect(pkg).toBeTruthy();
    expect(mock.db.site.get('portal').package).toBe('pkg-up');
    expect(mock.db.site.get('portal').siteType).toBe('SPA');
    expect(fs.existsSync(path.join(root, 'accounts', DOMAIN, 'sites', 'portal', 'dist.zip'))).toBe(true);
  });

  it('refuses package downloads from unexpected hosts', () => {
    expect(sites.storageUrlAllowed('https://dev9.prolibu.com/x.zip', { domain: DOMAIN })).toBe(true);
    expect(sites.storageUrlAllowed('https://bucket.s3.amazonaws.com/x.zip', { domain: DOMAIN })).toBe(true);
    expect(sites.storageUrlAllowed('https://evil.example/x.zip', { domain: DOMAIN })).toBe(false);
    expect(sites.storageUrlAllowed('http://dev9.prolibu.com/x.zip', { domain: DOMAIN })).toBe(false);
  });

  it('exposes the types with their notes and refuses compare-only pushes', async () => {
    const types = sync.describeTypes();
    // Custom objects and custom fields have no raw push here: the Data model tab publishes them.
    expect(types.map((t) => t.key)).toEqual(['scripts', 'sites', 'plugins', 'virtualTours']);
    expect(types.find((t) => t.key === 'plugins').canPush).toBe(false);
    await expect(sync.push('plugins', ctx, { log })).rejects.toThrow(/cannot be pushed/);
    const cmp = await sync.compare('plugins', ctx);
    expect(cmp.rows).toEqual([]);
    const vt = await sync.compare('virtualTours', { ...ctx, apiKey: null });
    expect(vt.notes[0]).toMatch(/No API key/);
  });

  it('runs jobs one at a time and records their log', async () => {
    const job = jobs.start('slow', async (log2) => { log2('a'); await new Promise((r) => setTimeout(r, 30)); log2('b'); return { ok: 1, failed: 0 }; });
    expect(job.status).toBe('running');
    expect(() => jobs.start('other', async () => {})).toThrow(/still running/);
    await new Promise((r) => setTimeout(r, 80));
    expect(jobs.view(jobs.get(job.id))).toMatchObject({ status: 'done', lines: ['a', 'b'], result: { ok: 1, failed: 0 } });
    const bad = jobs.start('bad', async () => { throw new Error('boom'); });
    await new Promise((r) => setTimeout(r, 20));
    expect(jobs.get(bad.id).status).toBe('error');
    expect(jobs.get(bad.id).error).toBe('boom');
  });

  it('serves compare and starts pull jobs through the web API', async () => {
    fs.writeFileSync(path.join(root, 'accounts', DOMAIN, 'profile.json'), JSON.stringify({ apiKey: 'k' }));
    const server = createServer({ rootDir: root, token: 't', baseUrlFor: () => mock.server.base });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (p, opts = {}) => {
      const res = await fetch(base + p, { method: opts.method || 'GET', headers: { 'x-ui-token': 't', ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      return { status: res.status, data: await res.json() };
    };
    try {
      const cmp = await call(`/api/accounts/${DOMAIN}/sync/scripts`);
      expect(cmp.status).toBe(200);
      expect(cmp.data.rows.map((r) => r.name)).toEqual(['hook-a', 'hook-b-dev']);
      expect((await call(`/api/accounts/${DOMAIN}/sync/nope`)).status).toBe(404);
      expect((await call(`/api/accounts/${DOMAIN}/sync/plugins/push`, { method: 'POST', body: {} })).status).toBe(400);
      const meta = await call('/api/accounts');
      expect(meta.data.meta.syncTypes.length).toBe(4);
      expect((await call(`/api/accounts/${DOMAIN}/sync/cobs/push`, { method: 'POST', body: {} })).status).toBe(404);
      fs.rmSync(path.join(root, 'accounts', DOMAIN, 'scripts', 'hook-b-dev'), { recursive: true, force: true });
      const started = await call(`/api/accounts/${DOMAIN}/sync/scripts/pull`, { method: 'POST', body: { names: ['hook-b-dev'] } });
      expect(started.status).toBe(202);
      expect(started.data.job.title).toBe(`Pull 1 scripts from ${DOMAIN}`);
      let job;
      for (let i = 0; i < 50; i += 1) {
        await new Promise((r) => setTimeout(r, 40));
        job = (await call(`/api/jobs/${started.data.job.id}`)).data;
        if (job.status !== 'running') break;
      }
      expect(job.status).toBe('done');
      expect(job.result).toEqual({ ok: 1, failed: 0 });
      expect(fs.existsSync(path.join(root, 'accounts', DOMAIN, 'scripts', 'hook-b-dev', 'config.json'))).toBe(true);
      expect((await call('/api/jobs/999')).status).toBe(404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('the Scripts and Sites tabs: new items and the Run panel', () => {
  const workspace = require('../cli/commands/ui/workspace');
  const scriptRun = require('../cli/commands/ui/scriptRun');
  // A key long enough that masking it cannot touch anything else in an answer.
  const KEY = 'ui-run-test-key-7f3a';
  const TEMPLATE = path.join(__dirname, '..', '.claude', 'skills', 'prolibu-scripts', 'assets', 'index.js');
  let root;
  let mock;
  let server;
  let base;
  const acc = () => path.join(root, 'accounts', DOMAIN);
  const call = async (p, opts = {}) => {
    const res = await fetch(base + p, { method: opts.method || 'GET', headers: { 'x-ui-token': 't', ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  const waitJob = async (id) => {
    let job;
    for (let i = 0; i < 100; i += 1) {
      job = (await call(`/api/jobs/${id}`)).data;
      if (job.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    return job;
  };
  const runUrl = (name) => `/api/accounts/${DOMAIN}/work/scripts/${name}/run`;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-new-run-'));
    // The template requires the repo's lib/ four levels up, as it does under the real accounts/.
    fs.symlinkSync(path.join(__dirname, '..', 'lib'), path.join(root, 'lib'));
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(root, 'node_modules'));
    write(path.join(acc(), 'profile.json'), JSON.stringify({ apiKey: KEY }));
    mock = mockPlatform();
    await mock.start();
    mock.seed('script', { scriptCode: 'taken', scriptName: 'taken', active: true, code: '// on the platform' });
    mock.seed('site', { siteCode: 'landing', siteName: 'landing', siteType: 'Static', active: true });
    server = createServer({ rootDir: root, token: 't', baseUrlFor: () => mock.server.base, dataModelOpts: { sleep: () => Promise.resolve() } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mock.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('makes the code of a new item from the name typed', () => {
    expect(workspace.itemCode('  Sync Contacts → HubSpot! ')).toBe('sync-contacts-hubspot');
    expect(workspace.itemCode('Cotización Rápida')).toBe('cotizacion-rapida');
    expect(workspace.itemCode('***')).toBe('');
    expect(workspace.itemCode(`${'a'.repeat(70)}-b`)).toBe('a'.repeat(60));
  });

  it('creates a script from the skill template and a site with a Cobalt page, refusing names already taken', async () => {
    const s = await call(`/api/accounts/${DOMAIN}/work/scripts`, { method: 'POST', body: { name: 'Sync Contacts' } });
    expect(s.status).toBe(201);
    expect(s.data).toEqual({ name: 'sync-contacts', kind: 'scripts', file: 'index.js', remoteChecked: true });
    const dir = path.join(acc(), 'scripts', 'sync-contacts');
    expect(fs.readFileSync(path.join(dir, 'index.js'), 'utf8')).toBe(fs.readFileSync(TEMPLATE, 'utf8'));
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))).toEqual({ variables: [], lifecycleHooks: [], readme: '', git: { repositoryUrl: '' } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toEqual({ minify: false, removeComments: true });
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toMatch(/^# sync-contacts\n/);
    expect(mock.calls.some((c) => c.method !== 'GET')).toBe(false);

    // The account already has it: Push would overwrite a record nobody pulled.
    const taken = await call(`/api/accounts/${DOMAIN}/work/scripts`, { method: 'POST', body: { name: 'Taken' } });
    expect(taken.status).toBe(409);
    expect(taken.data.error).toMatch(/already has a script called taken/);
    expect(fs.existsSync(path.join(acc(), 'scripts', 'taken'))).toBe(false);
    expect((await call(`/api/accounts/${DOMAIN}/work/scripts`, { method: 'POST', body: { name: 'sync contacts' } })).status).toBe(409);
    expect((await call(`/api/accounts/${DOMAIN}/work/scripts`, { method: 'POST', body: { name: '¿?' } })).status).toBe(400);

    const site = await call(`/api/accounts/${DOMAIN}/work/sites`, { method: 'POST', body: { name: 'Customer Portal' } });
    expect(site.status).toBe(201);
    expect(site.data).toMatchObject({ name: 'customer-portal', kind: 'sites', file: 'public/index.html' });
    const html = fs.readFileSync(path.join(acc(), 'sites', 'customer-portal', 'public', 'index.html'), 'utf8');
    expect(html).toContain(`https://${DOMAIN}/site/customer-portal/`);
    expect(html).toContain('/ui/static/cobalt/tokens/tokens.css');
    expect(JSON.parse(fs.readFileSync(path.join(acc(), 'sites', 'customer-portal', 'config.json'), 'utf8'))).toEqual({ siteType: 'Static' });
    expect((await call(`/api/accounts/${DOMAIN}/work/sites`, { method: 'POST', body: { name: 'Landing' } })).status).toBe(409);
  });

  it('checks a script against the account before a run, building it as Push would without touching dist/', async () => {
    const dir = path.join(acc(), 'scripts', 'sync-contacts');
    let chk = await call(runUrl('sync-contacts'));
    expect(chk.status).toBe(200);
    expect(chk.data).toMatchObject({ onAccount: false, sameCode: null, build: { ok: true } });
    expect(fs.existsSync(path.join(dir, 'dist'))).toBe(false);

    // Push and run, in one job: the script is created, then run by its _id with the query.
    const started = await call(runUrl('sync-contacts'), { method: 'POST', body: { query: 'name=Ana&limit=5', push: true } });
    expect(started.status).toBe(202);
    expect(started.data.job).toMatchObject({ kind: 'run', title: `Push and run sync-contacts on ${DOMAIN}` });
    const job = await waitJob(started.data.job.id);
    expect(job.status).toBe('done');
    expect(job.result).toMatchObject({ pushed: true, query: ['name=Ana', 'limit=5'], error: null, output: { ok: true, query: { name: 'Ana', limit: '5' } } });
    expect(job.result.logs.map((l) => l.message)).toEqual(['ran with {"name":"Ana","limit":"5"}']);
    const runCall = mock.calls.filter((c) => c.path === '/v2/script/run').pop();
    expect(runCall.query.scriptId).toBe(mock.db.script.get('sync-contacts')._id);

    chk = await call(runUrl('sync-contacts'));
    expect(chk.data).toMatchObject({ onAccount: true, active: true, sameCode: true, build: { ok: true } });

    // An edit not pushed yet: the account's code differs, and dist/ is still the pushed bundle.
    const pushed = fs.readFileSync(path.join(dir, 'dist', 'bundle.js'), 'utf8');
    fs.appendFileSync(path.join(dir, 'index.js'), "console.info('edited');\n");
    chk = await call(runUrl('sync-contacts'));
    expect(chk.data.sameCode).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'dist', 'bundle.js'), 'utf8')).toBe(pushed);

    // A build that fails says where, and nothing is sent.
    const good = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
    fs.writeFileSync(path.join(dir, 'index.js'), 'const x = require("./nope");\noutput = x;\n');
    chk = await call(runUrl('sync-contacts'));
    expect(chk.data.build).toMatchObject({ ok: false, location: { file: 'index.js', line: 1 } });
    expect(chk.data.build.error).toMatch(/Could not resolve/);
    fs.writeFileSync(path.join(dir, 'index.js'), good);
  });

  it("runs the account's version, reports a failed run, masks the key and reads the script's latest logs", async () => {
    let job = await waitJob((await call(runUrl('sync-contacts'), { method: 'POST', body: { query: 'fail=1' } })).data.job.id);
    expect(job.status).toBe('done');
    expect(job.result).toMatchObject({ pushed: false, error: 'Boom', output: null });
    expect(job.result.errorStack).toMatch(/Boom/);

    job = await waitJob((await call(runUrl('sync-contacts'), { method: 'POST', body: { query: 'leak=1' } })).data.job.id);
    expect(JSON.stringify(job.result)).not.toContain(KEY);
    expect(job.result.output.auth).toBe('Bearer ***');

    const logs = await call(`/api/accounts/${DOMAIN}/work/scripts/sync-contacts/logs`);
    expect(logs.status).toBe(200);
    expect(logs.data.logs.map((l) => l.message)).toEqual(['ran with {"leak":"1"}', 'ran with {"fail":"1"}', 'ran with {"name":"Ana","limit":"5"}']);

    // A bad query is refused before anything runs; a script the account lacks does not run.
    const runs = mock.calls.filter((c) => c.path === '/v2/script/run').length;
    expect((await call(runUrl('sync-contacts'), { method: 'POST', body: { query: 'scriptId=x' } })).status).toBe(400);
    expect((await call(runUrl('sync-contacts'), { method: 'POST', body: { query: 'bad key=1' } })).status).toBe(400);
    write(path.join(acc(), 'scripts', 'only-here', 'index.js'), 'output = 1;\n');
    job = await waitJob((await call(runUrl('only-here'), { method: 'POST', body: {} })).data.job.id);
    expect(job.status).toBe('error');
    expect(job.error).toMatch(/only-here is not on/);
    expect(mock.calls.filter((c) => c.path === '/v2/script/run').length).toBe(runs);
    expect((await call(runUrl('nowhere'))).status).toBe(404);
  });

  it('reads the query typed in the panel', () => {
    expect(scriptRun.queryPairs('')).toEqual([]);
    expect(scriptRun.queryPairs('?a=1&b=two words')).toEqual(['a=1', 'b=two words']);
    expect(scriptRun.queryPairs('a=1\nb=2')).toEqual(['a=1', 'b=2']);
    expect(scriptRun.queryPairs('x=a%3Db')).toEqual(['x=a=b']);
    expect(() => scriptRun.queryPairs('scriptId=1')).toThrow(/scriptId/);
  });
});
