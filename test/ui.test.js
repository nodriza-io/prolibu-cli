const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
/* global describe, beforeAll, afterAll, it, expect */

const info = require('../cli/core/accountInfo');
const accountApi = require('../api/accountClient');
const CLI = path.join(__dirname, '..', 'prolibu');

const run = (cmd, opts = {}) => execSync(cmd, {
  // No update check: a test run must not fetch, fast-forward this checkout or run npm install.
  stdio: 'pipe', timeout: 30000, env: { ...process.env, FORCE_COLOR: '0', PROLIBU_SKIP_CHECKS: '1' }, ...opts,
}).toString();

const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' }).toString().trim();

describe('Prolibu CLI - ui command', () => {
  it('is listed in the main help', () => {
    const out = run(`${CLI}`);
    expect(out).toContain('ui ');
    expect(out).toContain('./prolibu ui');
  });

  it('is listed in the account help', () => {
    const out = run(`${CLI} account`);
    expect(out).toContain('ui');
  });

  it('refuses to run without a terminal instead of hanging', () => {
    let error = null;
    try {
      run(`${CLI} ui`);
    } catch (err) {
      error = err;
    }
    expect(error).not.toBeNull();
    expect(error.stderr.toString()).toContain('needs a terminal');
  });
});

describe('accountInfo helpers', () => {
  let root;
  const mk = (...parts) => {
    const p = path.join(root, ...parts);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-ui-'));
    // dev9.prolibu.com: git repo, key set, scripts/sites/objects/vt
    const dev = mk('accounts', 'dev9.prolibu.com');
    git(dev, ['init', '-q']);
    mk('accounts', 'dev9.prolibu.com', 'scripts', 'hook-a');
    fs.writeFileSync(path.join(dev, 'scripts', 'hook-a', 'index.js'), '// a');
    fs.writeFileSync(path.join(dev, 'scripts', 'hook-a', 'config.json'), JSON.stringify({ lifecycleHooks: ['Contact', 'Deal'] }));
    mk('accounts', 'dev9.prolibu.com', 'scripts', 'hook-b');
    mk('accounts', 'dev9.prolibu.com', 'sites', 'portal', 'public');
    fs.writeFileSync(path.join(dev, 'sites', 'portal', 'config.json'), JSON.stringify({ siteType: 'SPA' }));
    mk('accounts', 'dev9.prolibu.com', 'objects');
    fs.writeFileSync(path.join(dev, 'objects', 'Vehicle.json'), JSON.stringify({ object: 'Vehicle', kind: 'custom', fields: { plate: { type: 'string' } } }));
    fs.writeFileSync(path.join(dev, 'objects', 'Deal.json'), JSON.stringify({ object: 'Deal', kind: 'standard', fields: { a: { type: 'string' }, b: { type: 'number' } }, overrides: {} }));
    // What ./prolibu object pull writes (raw records) is not part of the Data model.
    mk('accounts', 'dev9.prolibu.com', 'objects', 'CustomField');
    fs.writeFileSync(path.join(dev, 'objects', 'CustomField', 'Deal.json'), JSON.stringify({ objectAssigned: 'Deal', customFields: { a: {}, b: {} } }));
    mk('accounts', 'dev9.prolibu.com', 'vt', 'cars', 'virtualTours', 'BMW_X3');
    mk('accounts', 'dev9.prolibu.com', 'vt', 'cars', 'virtualTours', 'EXAMPLE_TOUR');
    mk('accounts', 'dev9.prolibu.com', 'legacy-folder');
    // acme.prolibu.com: production, no git, no profile
    mk('accounts', 'acme.prolibu.com', 'scripts', 'x');
    // not-a-domain: invalid folder name, broken profile
    const bad = mk('accounts', 'not-a-domain');
    fs.writeFileSync(path.join(bad, 'profile.json'), '{ broken');
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('tells production from test domains', () => {
    expect(info.isLikelyProduction('dev10.prolibu.com')).toBe(false);
    expect(info.isLikelyProduction('stg.prolibu.com')).toBe(false);
    expect(info.isLikelyProduction('qa.prolibu.com')).toBe(false);
    expect(info.isLikelyProduction('suite.prolibu.com')).toBe(true);
    expect(info.isLikelyProduction('crm.example.com')).toBe(true);
  });

  it('validates domains', () => {
    expect(info.isValidDomain('dev9.prolibu.com')).toBe(true);
    expect(info.isValidDomain('account-acme')).toBe(false);
    expect(info.isValidDomain('../x')).toBe(false);
    expect(info.isValidDomain('')).toBe(false);
  });

  it('lists the accounts sorted with their key state', () => {
    const accounts = info.listAccounts(root);
    expect(accounts.map((a) => a.domain)).toEqual(['acme.prolibu.com', 'dev9.prolibu.com', 'not-a-domain']);
    const byDomain = Object.fromEntries(accounts.map((a) => [a.domain, a]));
    expect(byDomain['dev9.prolibu.com'].key).toBe('missing');
    expect(byDomain['acme.prolibu.com'].production).toBe(true);
    expect(byDomain['not-a-domain'].valid).toBe(false);
    expect(byDomain['not-a-domain'].key).toBe('not valid JSON');
    expect(byDomain['not-a-domain'].warnings.join(' ')).toMatch(/not a domain/);
  });

  it('counts and describes local resources', () => {
    const acc = info.describeAccount(root, 'dev9.prolibu.com');
    expect(acc.counts).toEqual({ scripts: 2, sites: 1, plugins: 0, vt: 1, objects: 2, other: 1 });
    const scripts = Object.fromEntries(acc.resources.scripts.map((s) => [s.name, s.detail]));
    expect(scripts['hook-a']).toContain('hooks: Contact, Deal');
    expect(scripts['hook-b']).toContain('no index.js');
    expect(acc.resources.sites[0]).toEqual({ name: 'portal', detail: 'SPA' });
    expect(acc.resources.vt[0].detail).toBe('1 tour(s)');
    expect(Object.fromEntries(acc.resources.objects.map((o) => [o.name, o.detail]))).toEqual({ Deal: 'object · 2 field(s)', Vehicle: 'custom object · 1 field(s)' });
    expect(acc.resources.other[0].name).toBe('legacy-folder');
  });

  it('writes the key to a private file and reads it back without logging', () => {
    const logs = [];
    const orig = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      const file = info.writeApiKey(root, 'dev9.prolibu.com', 'secret-key-123');
      expect(file).toBe(info.profilePath(root, 'dev9.prolibu.com'));
    } finally {
      console.log = orig;
    }
    expect(logs.join('\n')).not.toContain('secret-key-123');
    expect(info.readApiKey(root, 'dev9.prolibu.com')).toBe('secret-key-123');
    expect(info.keyState(info.profilePath(root, 'dev9.prolibu.com'))).toBe('set');
    expect(fs.statSync(info.profilePath(root, 'dev9.prolibu.com')).mode & 0o777).toBe(0o600);
    // Other fields survive a replacement.
    const file = info.profilePath(root, 'dev9.prolibu.com');
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'old', note: 'keep' }));
    info.writeApiKey(root, 'dev9.prolibu.com', 'new');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ apiKey: 'new', note: 'keep' });
  });

  it('warns when profile.json is not ignored and fixes it', () => {
    const dir = info.accountDir(root, 'dev9.prolibu.com');
    let acc = info.describeAccount(root, 'dev9.prolibu.com');
    expect(acc.git).not.toBeNull();
    expect(acc.git.profileIgnored).toBe(false);
    expect(acc.warnings.join(' ')).toMatch(/not git-ignored/);

    expect(info.ensureProfileIgnored(dir)).toBe('added');
    expect(info.ensureProfileIgnored(dir)).toBe('already ignored');
    acc = info.describeAccount(root, 'dev9.prolibu.com');
    expect(acc.git.profileIgnored).toBe(true);
    expect(acc.warnings).toEqual([]);
    expect(info.ensureProfileIgnored(info.accountDir(root, 'acme.prolibu.com'))).toBe('not a git repository');
  });

  it('reports a committed profile.json as tracked', () => {
    const dir = info.accountDir(root, 'dev9.prolibu.com');
    git(dir, ['add', '-f', 'profile.json']);
    expect(info.ensureProfileIgnored(dir)).toBe('tracked');
    const acc = info.describeAccount(root, 'dev9.prolibu.com');
    expect(acc.git.profileTracked).toBe(true);
    expect(acc.warnings.join(' ')).toMatch(/committed/);
    git(dir, ['rm', '--cached', '-q', 'profile.json']);
  });

  it('hides credentials in remote URLs', () => {
    expect(info.safeRemote('https://user:token@github.com/org/repo.git')).toBe('https://***@github.com/org/repo.git');
    expect(info.safeRemote('git@github.com:org/repo.git')).toBe('git@github.com:org/repo.git');
    expect(info.safeRemote(null)).toBeNull();
  });
});

describe('accountClient helpers', () => {
  it('summarizes who a key acts as', () => {
    const admin = accountApi.summarizeMe({ profile: { firstName: 'Ana', lastName: 'Ruiz', email: 'a@x.com', isAdmin: true, status: 'Active', roles: [{ roleName: 'Admin' }] }, permissions: [] });
    expect(admin).toMatchObject({ name: 'Ana Ruiz', email: 'a@x.com', isAdmin: true, access: 'admin', roles: ['Admin'] });
    expect(accountApi.summarizeMe({ profile: { isAdmin: true }, permissions: ['Resource@Deal.find'] }).access).toBe('admin-scoped');
    expect(accountApi.summarizeMe({ profile: { isAdmin: false, roles: ['Seller'] }, permissions: ['Resource@Deal.find'] })).toMatchObject({ access: 'roles', roles: ['Seller'] });
    expect(accountApi.summarizeMe(null).name).toBeNull();
  });

  it('describes request errors without the key', () => {
    expect(accountApi.describeError({ response: { status: 401 } })).toBe('key refused (401)');
    expect(accountApi.describeError({ response: { status: 403 } })).toBe('no permission (403)');
    expect(accountApi.describeError({ response: { status: 404 } })).toBe('not on this account (404)');
    expect(accountApi.describeError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND x' })).toBe('ENOTFOUND');
    expect(accountApi.describeError({ code: 'ECONNABORTED' })).toBe('timeout');
  });

  it('maps platform documents to rows', () => {
    const res = accountApi.REMOTE_RESOURCES.find((r) => r.key === 'endpoints');
    const row = accountApi.toItem(res, { _id: '1', endpointCode: 'ENP-1', endpointName: 'Orders', method: 'POST', routeName: 'orders', active: false });
    expect(row).toEqual({ id: '1', code: 'ENP-1', name: 'Orders', detail: 'POST orders', active: false });
    for (const r of accountApi.REMOTE_RESOURCES) {
      expect(r.path).toMatch(/^\/v2\/[a-z]+$/);
      expect(typeof r.code).toBe('string');
    }
  });

  it('reports an unreachable account without throwing', async () => {
    const result = await accountApi.checkKey('127.0.0.1:1', 'not-a-key');
    expect(result.keyWorks).toBeNull();
    expect(result.message).not.toContain('not-a-key');
  });
});

describe('ui web server', () => {
  const http = require('http');
  const { createServer } = require('../cli/commands/ui/server');
  const actions = require('../cli/core/accountActions');
  const TOKEN = 'test-token';
  let root;
  let server;
  let base;

  const call = async (p, opts = {}) => {
    const headers = { 'x-ui-token': TOKEN, ...(opts.headers || {}) };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method: opts.method || 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, data, text };
  };

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-web-'));
    fs.mkdirSync(path.join(root, 'accounts', 'qa.prolibu.com', 'sites', 'portal', 'public'), { recursive: true });
    server = createServer({ rootDir: root, token: TOKEN });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('serves the page', async () => {
    const r = await call('/');
    expect(r.status).toBe(200);
    expect(r.text).toContain('<title>Prolibu CLI</title>');
  });

  it('serves the page at every address of the app, and nothing else in its place', async () => {
    const html = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
    for (const p of ['/dev10.prolibu.com/scripts', '/dev10.prolibu.com/sites/portal/public/index.html', '/dev10.prolibu.com/datamodel/Pet/age?chat=brand-kit']) {
      const r = await call(p, { headers: html });
      expect(r.status).toBe(200);
      expect(r.text).toContain('<title>Prolibu CLI</title>');
    }
    // Not a navigation (an image, a script, a fetch), or the server's own paths: their own answer.
    expect((await call('/favicon.ico', { headers: { accept: 'image/avif,image/webp,*/*' } })).status).toBe(404);
    expect((await call('/dev10.prolibu.com/scripts')).status).toBe(404);
    expect((await call('/api/nope', { headers: html })).status).toBe(404);
    expect((await call('/vendor/nope.js', { headers: html })).status).toBe(404);
    expect((await call('/preview/nope', { headers: html })).status).not.toBe(200);
    expect((await call('/dev10.prolibu.com/scripts', { method: 'POST', headers: html, body: {} })).status).toBe(404);
  });

  it('refuses API calls without the token', async () => {
    const r = await call('/api/accounts', { headers: { 'x-ui-token': 'wrong' } });
    expect(r.status).toBe(401);
  });

  it('refuses requests for another host', async () => {
    const status = await new Promise((resolve, reject) => {
      const u = new URL(base);
      http.get({ host: u.hostname, port: u.port, path: '/api/accounts', headers: { host: 'evil.example', 'x-ui-token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    expect(status).toBe(403);
  });

  it('lists the accounts with their resources and the type labels', async () => {
    const r = await call('/api/accounts');
    expect(r.status).toBe(200);
    expect(r.data.accounts.map((a) => a.domain)).toEqual(['qa.prolibu.com']);
    expect(r.data.accounts[0].counts.sites).toBe(1);
    expect(r.data.meta.localTypes.map((t) => t.key)).toContain('scripts');
    expect(r.data.meta.remoteTypes.map((t) => t.key)).toContain('endpoints');
  });

  it('creates an account without a repository', async () => {
    const r = await call('/api/accounts', { method: 'POST', body: { domain: 'dev98.prolibu.com', initGit: true } });
    expect(r.status).toBe(201);
    expect(r.data.account.key).toBe('empty');
    expect(r.data.account.git).not.toBeNull();
    expect(r.data.keySaved).toBe(false);
    const dir = path.join(root, 'accounts', 'dev98.prolibu.com');
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(true);
    expect(fs.statSync(path.join(dir, 'profile.json')).mode & 0o777).toBe(0o600);
  });

  it('rejects a duplicate or invalid domain and an option-looking repo', async () => {
    expect((await call('/api/accounts', { method: 'POST', body: { domain: 'dev98.prolibu.com' } })).status).toBe(400);
    expect((await call('/api/accounts', { method: 'POST', body: { domain: '../etc' } })).status).toBe(400);
    expect((await call('/api/accounts', { method: 'POST', body: { domain: 'dev97.prolibu.com', repo: '--upload-pack=x' } })).status).toBe(400);
    expect(fs.existsSync(path.join(root, 'accounts', 'dev97.prolibu.com'))).toBe(false);
  });

  it('saves a key without echoing it and reports the account did not answer', async () => {
    const r = await call('/api/accounts/dev98.prolibu.com/key', { method: 'POST', body: { apiKey: 'web-secret-key' } });
    expect(r.status).toBe(200);
    expect(r.text).not.toContain('web-secret-key');
    expect(r.data.check.keyWorks).toBeNull();
    expect(info.readApiKey(root, 'dev98.prolibu.com')).toBe('web-secret-key');
    const acc = await call('/api/accounts/dev98.prolibu.com');
    expect(acc.data.key).toBe('set');
    expect(acc.text).not.toContain('web-secret-key');
  }, 30000);

  it('answers 404 for an unknown account and 400 when a key is missing', async () => {
    expect((await call('/api/accounts/nope.prolibu.com')).status).toBe(404);
    expect((await call('/api/accounts/qa.prolibu.com/remote')).status).toBe(400);
  });

  it('shows git status and refuses to push without a message', async () => {
    const st = await call('/api/accounts/dev98.prolibu.com/status');
    expect(st.status).toBe(200);
    expect(st.data.status).toContain('.gitignore');
    const push = await call('/api/accounts/dev98.prolibu.com/push', { method: 'POST', body: { message: '' } });
    expect(push.status).toBe(400);
    expect(push.data.error).toMatch(/commit message/);
    expect((await call('/api/accounts/qa.prolibu.com/pull', { method: 'POST', body: {} })).status).toBe(400);
  });

  it('blocks a push that would publish the key', () => {
    const dir = path.join(root, 'accounts', 'dev98.prolibu.com');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
    const acc = info.describeAccount(root, 'dev98.prolibu.com');
    expect(actions.pushBlocker(acc)).toMatch(/not git-ignored/);
    expect(() => actions.gitPush({ rootDir: root, domain: 'dev98.prolibu.com', message: 'x' })).toThrow(/not git-ignored/);
  });
});

describe('ui web server vendor assets', () => {
  const { createServer } = require('../cli/commands/ui/server');
  let server;
  let base;
  beforeAll(async () => {
    server = createServer({ rootDir: os.tmpdir(), token: 't' });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

  it('serves Cobalt, its tokens, the icons and the font without a token', async () => {
    for (const [p, type] of [['/vendor/cobalt/cobalt.esm.js', 'text/javascript'], ['/vendor/tokens/tokens.css', 'text/css'], ['/vendor/tokens/tokens-dark.css', 'text/css'], ['/vendor/phosphor/regular/plus.svg', 'image/svg+xml'], ['/vendor/fonts/geist-sans/Geist-Variable.woff2', 'font/woff2']]) {
      const res = await fetch(base + p);
      expect([p, res.status]).toEqual([p, 200]);
      expect(res.headers.get('content-type')).toContain(type);
    }
  });

  it('refuses paths outside the vendor folders', async () => {
    expect((await fetch(`${base}/vendor/cobalt/..%2F..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/vendor/cobalt/../package.json`)).status).toBe(404);
    expect((await fetch(`${base}/vendor/other/x.js`)).status).toBe(404);
    expect((await fetch(`${base}/vendor/cobalt/missing.js`)).status).toBe(404);
  });

  it('loads Cobalt from local paths in the page', async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('/vendor/cobalt/cobalt.esm.js');
    expect(html).toContain('/vendor/tokens/tokens.css');
    expect(html).toContain('__cobaltIconBasePath');
    expect(html).not.toMatch(/<button\b|<input\b|<select\b/);
  });
});
