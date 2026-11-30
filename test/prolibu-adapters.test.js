/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const adapter = require('../.claude/skills/prolibu-adapters/scripts/adapter');

const SLUG = 'acme';
const SECRET = 'fake-client-secret-123456';
const OAUTH = {
  baseUrl: 'https://api.acme.example.com/v1',
  clientId: 'fake-client-id',
  clientSecret: SECRET,
  tokenUrl: 'https://auth.acme.example.com/oauth/token',
};
const FAKE_KEY = 'k'.repeat(20);
const APIKEY = { baseUrl: 'api.acme.example.com', apiKey: FAKE_KEY };

let rootDir;

async function run(args) {
  let text = '';
  const code = await adapter.main(args, { rootDir, stdout: (s) => { text += s; } });
  return { code, out: JSON.parse(text), text };
}

function adapterFile() {
  return path.join(rootDir, 'lib', 'vendors', SLUG, 'AcmeApi.js');
}

function mutate(pairs) {
  let text = fs.readFileSync(adapterFile(), 'utf8');
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`mutation target not found: ${from}`);
    text = text.split(from).join(to);
  }
  fs.writeFileSync(adapterFile(), text);
}

function status(out, id) {
  const c = out.checks.find((x) => x.id === id);
  return c && c.status;
}

async function check(config = OAUTH) {
  return run(['check', SLUG, '--config', JSON.stringify(config)]);
}

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-adapters-'));
});

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true });
});

describe('scaffold', () => {
  test('preview lists the files and writes nothing', async () => {
    const { code, out } = await run(['scaffold', SLUG]);
    expect(code).toBe(0);
    expect(out.status).toBe('preview');
    expect(out.files.map((f) => f.path)).toEqual([
      'lib/vendors/acme/AcmeApi.js', 'lib/vendors/acme/maps/ContactMap.js', 'lib/vendors/acme/README.md', 'test/vendor-acme.test.js',
    ]);
    expect(fs.existsSync(path.join(rootDir, 'lib'))).toBe(false);
    expect(out.nextStep).toMatch(/STOP HERE and end your turn/);
  });

  test('refuses bad or reserved names before touching anything', async () => {
    for (const bad of ['Acme', 'a', 'acme-crm', '../x', 'prolibu']) {
      const { code, out } = await run(['scaffold', bad]);
      expect(code).toBe(2);
      expect(out.status).toBe('usage');
    }
    expect((await run(['scaffold', SLUG, '--name', 'acme'])).code).toBe(2);
  });

  test('creates the files with the names filled in, and never overwrites', async () => {
    const { code, out } = await run(['scaffold', SLUG, '--confirmed']);
    expect(code).toBe(0);
    expect(out.status).toBe('created');
    const api = fs.readFileSync(adapterFile(), 'utf8');
    expect(api).toMatch(/class AcmeApi/);
    expect(api).not.toMatch(/__NAME__|__SLUG__/);
    expect(api).toMatch(/acme-token-/);
    expect(fs.readFileSync(path.join(rootDir, 'test', 'vendor-acme.test.js'), 'utf8')).toMatch(/lib\/vendors\/acme\/AcmeApi/);
    const again = await run(['scaffold', SLUG, '--confirmed']);
    expect(again.code).toBe(3);
    expect(again.out.blockers.join(' ')).toMatch(/already exists/);
  });

  test('the generated map works with DataMapper', async () => {
    await run(['scaffold', SLUG, '--confirmed']);
    const map = require(path.join(rootDir, 'lib', 'vendors', SLUG, 'maps', 'ContactMap.js'));
    const DataMapper = require('../lib/vendors/prolibu/DataMapper');
    const out = await DataMapper.mapWithConfig({
      data: { firstName: 'Ana', email: ' Ana@Example.com ', address: { city: 'Bogota' } },
      config: { map, globalTransforms: {}, globalAfterTransforms: {} },
      event: { transforms: {}, afterTransforms: {} },
    });
    expect(out).toEqual({ first_name: 'Ana', email: 'ana@example.com', city: 'Bogota' });
  });
});

describe('check on the scaffolded adapter', () => {
  beforeEach(async () => {
    await run(['scaffold', SLUG, '--confirmed']);
  });

  test('OAuth mode passes every contract check against the fake vendor', async () => {
    const { code, out, text } = await check();
    expect(out.checks.filter((c) => c.status !== 'pass')).toEqual([]);
    expect(code).toBe(0);
    expect(out.summary.pass).toBe(14);
    expect(text).not.toContain(SECRET);
  });

  test('API key mode skips the token checks and passes the rest', async () => {
    const { code, out } = await check(APIKEY);
    expect(code).toBe(0);
    expect(['tokenCache', 'tokenRetry', 'cacheAfterFailure'].map((id) => status(out, id))).toEqual(['skip', 'skip', 'skip']);
    expect(out.summary.fail).toBe(0);
    expect(out.summary.warn).toBe(0);
  });

  test('usage errors: missing config, path outside lib/vendors, unknown vendor', async () => {
    expect((await run(['check', SLUG])).code).toBe(2);
    expect((await run(['check', 'test/vendor-acme.test.js', '--config', '{}'])).code).toBe(2);
    expect((await run(['check', 'nosuch', '--config', '{}'])).code).toBe(2);
    expect((await run(['check', SLUG, '--config', '{bad'])).code).toBe(2);
  });

  // Each rule broken on purpose once: the matching check must catch it.
  const breaks = [
    ['sandbox', 'fail', [['\'use strict\';', '\'use strict\';\nconst crypto = require(\'crypto\');\nvoid crypto;']]],
    ['sandbox', 'fail', [['const clean = String(url)', 'void Buffer;\n  const clean = String(url)']]],
    ['exports', 'fail', [['  getRefUrl(objectType, id) {', '  getRefLink(objectType, id) {']]],
    ['constructor', 'fail', [['    this.http = axios.create({', '    axios.get(`${this.baseUrl}/ping`).catch(() => {});\n    this.http = axios.create({']]],
    ['findOneNotFound', 'fail', [['      if (err.statusCode === 404) return null;\n', '']]],
    ['deleteNotFound', 'fail', [['      if (err.statusCode === 404) return false;\n', '']]],
    ['errorStatus', 'warn', [['  error.statusCode = res ? res.status : null;', '  error.statusCode = res && res.status === 404 ? 404 : null;']]],
    ['findShape', 'fail', [['        startIndex: (pg - 1) * lim,', '        startIndex: pg,']]],
    ['filterSafety', 'fail', [['      if ([\'string\', \'number\', \'boolean\'].includes(typeof value)) {', '      if (true) {']]],
    ['filterSafety', 'warn', [['      throw new Error(`AcmeApi.find: the filter on', '      continue;\n      throw new Error(`AcmeApi.find: the filter on']]],
    ['tokenCache', 'fail', [['    if (this.canCache) await setVariable(this.tokenKey, JSON.stringify(this.token));\n', '']]],
    ['tokenRetry', 'fail', [['      if (status === 401 && this.mode === \'oauth\' && !retried) {', '      if (false) {']]],
    ['cacheAfterFailure', 'fail', [
      ['  if (!found || typeof found.value !== \'string\' || !found.value) return null;', '  if (found) return JSON.parse(found.value);\n  if (!found) return null;'],
      ['await setVariable(this.tokenKey, \'{}\');', 'await setVariable(this.tokenKey, \'\');'],
    ]],
    ['refData', 'fail', [['    this.appUrl = withScheme(appUrl || baseUrl);', '    this.appUrl = `https://${appUrl || baseUrl}`;']]],
    ['noSecretsInLogs', 'fail', [['    if (this.mode === \'apiKey\') return this.credentials.apiKey;', '    console.log(\'auth with\', this.credentials.clientSecret);\n    if (this.mode === \'apiKey\') return this.credentials.apiKey;']]],
  ];

  test.each(breaks.map((b, i) => [i, ...b]))('break %i is caught by %s (%s)', async (_i, id, expected, pairs) => {
    mutate(pairs);
    const { code, out, text } = await check();
    expect(status(out, id)).toBe(expected);
    expect(code).toBe(expected === 'fail' ? 3 : 0);
    expect(text).not.toContain(SECRET);
  });
});

describe('sandbox scan', () => {
  test('ignores comments and URLs inside strings, follows relative requires', () => {
    const dir = path.join(rootDir, 'lib', 'vendors', 'zed');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ZedApi.js'), [
      '// no Buffer, no fetch( here',
      '/* process.env is not available */',
      'const helper = require(\'./helper\');',
      'const u = \'https://example.com/x\'; // fetch(u) would fail',
      'module.exports = { helper, u };',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'helper.js'), 'module.exports = () => new URL("https://example.com");\n');
    const scan = adapter.sandboxFindings(path.join(dir, 'ZedApi.js'), rootDir);
    expect(scan.files.sort()).toEqual(['lib/vendors/zed/ZedApi.js', 'lib/vendors/zed/helper.js']);
    expect(scan.findings.map((f) => `${f.where} ${f.level}`)).toEqual(['lib/vendors/zed/helper.js:1 fail']);
  });
});

describe('outbound hook script', () => {
  const D = 'dev99.example.com';
  const P = 'acme-sync';

  function clearTodos() {
    for (const f of [adapterFile(), path.join(rootDir, 'lib', 'vendors', SLUG, 'maps', 'ContactMap.js')]) {
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/TODO\(vendor\)/g, 'Vendor'));
    }
  }

  test('blocks while the adapter still has TODO(vendor) markers', async () => {
    await run(['scaffold', SLUG, '--confirmed']);
    const { code, out } = await run(['outbound', SLUG, '--domain', D, '--prefix', P]);
    expect(code).toBe(3);
    expect(out.blockers[0]).toMatch(/^lib\/vendors\/acme\/AcmeApi\.js:\d+$/);
    expect(out.error).toMatch(/TODO\(vendor\)/);
  });

  test('preview writes nothing; needs a scaffolded adapter; never overwrites', async () => {
    expect((await run(['outbound', SLUG, '--domain', D, '--prefix', P])).code).toBe(2);
    await run(['scaffold', SLUG, '--confirmed']);
    clearTodos();
    for (const bad of [['--domain', 'nodots', '--prefix', P], ['--domain', D, '--prefix', 'Bad_Prefix']]) {
      expect((await run(['outbound', SLUG, ...bad])).code).toBe(2);
    }
    const preview = await run(['outbound', SLUG, '--domain', D, '--prefix', P]);
    expect(preview.code).toBe(0);
    expect(preview.out).toMatchObject({ status: 'preview', file: `accounts/${D}/scripts/${P}/index.js`, lifecycleHooks: ['Contact'] });
    expect(preview.out.nextStep).toMatch(/BLOCK_SAVE_ON_VENDOR_ERROR.*STOP HERE/);
    expect(fs.existsSync(path.join(rootDir, 'accounts'))).toBe(false);
    expect((await run(['outbound', SLUG, '--domain', D, '--prefix', P, '--confirmed'])).out.status).toBe('created');
    expect((await run(['outbound', SLUG, '--domain', D, '--prefix', P, '--confirmed'])).code).toBe(3);
  });

  // Bundled the way `./prolibu script` bundles (esbuild, cjs, node) and run in a vm context with
  // only the sandbox's globals, against a local fake vendor.
  test('bundled and run like the platform: links on create, skips unchanged saves, logs vendor errors', async () => {
    const http = require('http');
    const vm = require('vm');
    const esbuild = require('esbuild');
    await run(['scaffold', SLUG, '--confirmed']);
    clearTodos();
    fs.cpSync(path.join(__dirname, '..', 'lib', 'vendors', 'prolibu'), path.join(rootDir, 'lib', 'vendors', 'prolibu'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'lib', 'utils'), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'lib', 'utils', 'variables.js'), path.join(rootDir, 'lib', 'utils', 'variables.js'));
    await run(['outbound', SLUG, '--domain', D, '--prefix', P, '--confirmed']);
    const entry = path.join(rootDir, 'accounts', D, 'scripts', P, 'index.js');
    const outfile = path.join(rootDir, 'bundle.js');
    await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', outfile, format: 'cjs', sourcemap: false, minify: false, logLevel: 'silent' });
    const code = fs.readFileSync(outfile, 'utf8');

    const seen = [];
    let fail = false;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url.split('?')[0], body: raw ? JSON.parse(raw) : null, auth: req.headers.authorization });
        res.writeHead(fail ? 500 : 200, { 'Content-Type': 'application/json' });
        if (fail) return res.end(JSON.stringify({ message: 'vendor down' }));
        if (req.method === 'POST') return res.end(JSON.stringify({ id: 'v-1' }));
        return res.end(JSON.stringify({ id: 'v-1', email: 'ana@example.com' }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const logs = [];

    async function runHook(eventName, eventData) {
      const context = vm.createContext({
        console: { log: () => {}, info: () => {}, warn: (m) => logs.push(m), error: (m) => logs.push(m) },
        setVariable: async () => ({ variables: [] }),
        setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, URLSearchParams,
        axios: require('axios'),
        localDomain: D, env: 'dev', scriptCode: `${P}-dev`,
        variables: [{ key: 'acme-base-url', value: origin }, { key: 'acme-api-key', value: FAKE_KEY }],
        lifecycleHooks: ['Contact'], eventName, eventData, output: null,
        process: undefined, require: undefined, global: undefined, module: undefined,
      });
      const result = vm.runInContext(code, context);
      await result;
      return context.eventData;
    }

    try {
      const doc = { _id: 'a'.repeat(24), firstName: 'Ana', email: ' ANA@example.com ' };
      const created = await runHook('Contact.beforeCreate', { doc });
      expect(created.doc).toMatchObject({ refId: 'v-1', refUrl: `${origin}/contacts/v-1` });
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /contacts', 'GET /contacts/v-1']);
      expect(seen[0].body).toEqual({ first_name: 'Ana', email: 'ana@example.com' });
      expect(seen[0].auth).toBe(`Bearer ${FAKE_KEY}`);

      seen.length = 0;
      const linked = { ...doc, refId: 'v-1' };
      await runHook('Contact.beforeUpdate', { doc: linked, payload: {}, beforeUpdateDoc: linked });
      expect(seen).toEqual([]);

      await runHook('Contact.beforeUpdate', { doc: { ...linked, firstName: 'Ana Maria' }, payload: { firstName: 'Ana Maria' }, beforeUpdateDoc: linked });
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['PATCH /contacts/v-1', 'GET /contacts/v-1']);

      fail = true;
      const failed = await runHook('Contact.beforeCreate', { doc: { _id: 'b'.repeat(24), firstName: 'Luis' } });
      expect(failed.doc.refId).toBeUndefined();
      expect(logs.join(' ')).toMatch(/\[acme\] beforeCreate failed .*vendor down/);
      expect(logs.join(' ')).not.toContain(FAKE_KEY);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
