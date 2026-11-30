/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const plugin = require('../.claude/skills/prolibu-plugins/scripts/plugin');

const D = 'dev99.example.com';
const P = 'qa-widget';
const KEY = 'k'.repeat(64);
const PKG_OLD = 'a'.repeat(24);

let rootDir;
let out;
let err;
let calls;
let cliCalls;
let state;

function respond(status, body) {
  return { status, text: async () => JSON.stringify(body) };
}

function doc(code, extra = {}) {
  return {
    _id: 'c'.repeat(24), pluginCode: code, pluginName: 'QaWidget', active: true, version: '1.0.0',
    package: PKG_OLD, updatedAt: 'T1', optionsSchema: { type: 'object' }, createdBy: 'd'.repeat(24),
    internalNote: 'must not leak', ...extra,
  };
}

// Shaped after the verified server: GET /v2/plugin/<code> answers 404 when the code does not exist.
async function fakeFetch(url, init) {
  const u = new URL(url);
  calls.push({ method: init.method, path: u.pathname });
  const pub = u.pathname.match(/^\/plugins\/([a-f0-9]{24})\/public\/plugins\/([^/]+)\/([^/]+)\.js$/);
  if (init.method === 'GET' && pub) {
    calls[calls.length - 1].auth = Boolean(init.headers && init.headers.Authorization);
    return state.liveBundle !== undefined ? { status: 200, text: async () => state.liveBundle } : respond(404, {});
  }
  const m = u.pathname.match(/^\/v2\/plugin\/([^/]+)$/);
  if (init.method === 'PATCH' && m) {
    const code = decodeURIComponent(m[1]);
    const body = JSON.parse(init.body);
    calls[calls.length - 1].body = body;
    if (!state.docs[code]) return respond(404, { error: 'Not found.' });
    state.docs[code] = { ...state.docs[code], ...body, updatedAt: 'T-patched' };
    return respond(200, state.docs[code]);
  }
  if (init.method === 'GET' && m) {
    const found = state.docs[decodeURIComponent(m[1])];
    return found ? respond(200, found) : respond(404, { error: 'Not found.' });
  }
  return respond(404, { error: `unexpected ${init.method} ${u.pathname}` });
}

function pluginDir() {
  return path.join(rootDir, 'accounts', D, 'plugins', P);
}

function writeLocalPlugin({ bundle = true, containerId = `${P}-plugin`, version = '1.2.0' } = {}) {
  const dir = pluginDir();
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: P, version }));
  if (bundle) {
    fs.writeFileSync(path.join(dir, 'dist', `${P}.js`), `(function(e){e["${P}"]={components:[{containerId:"${containerId}",render(){}}]}})(window);`);
  }
}

const run = (argv, extra = {}) => plugin.main(argv, {
  rootDir,
  fetchImpl: fakeFetch,
  stdout: { write: (s) => { out += s; } },
  stderr: { write: (s) => { err += s; } },
  runCli: async (args) => {
    cliCalls.push(args);
    if (state.onCli) state.onCli(args);
    return { code: 0, output: state.cliOutput || '[DONE]' };
  },
  build: async () => {},
  ...extra,
});

const json = () => JSON.parse(out);

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'));
  fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  fs.mkdirSync(path.join(rootDir, 'accounts', D, '.git'));
  out = '';
  err = '';
  calls = [];
  cliCalls = [];
  state = { docs: {} };
});

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true });
});

describe('validatePrefix', () => {
  test.each(['My Plugin', 'a/b', '', 'UPPER', '-lead', 'a'.repeat(51), '../x'])('rejects %p', (p) => {
    expect(plugin.validatePrefix(p)).toBe(false);
  });
  test.each(['qa-widget', 'plugin2', 'ab'])('accepts %p', (p) => {
    expect(plugin.validatePrefix(p)).toBe(true);
  });
});

describe('preview-create', () => {
  test('blocks when the local plugin folder is not empty, without running the CLI', async () => {
    fs.mkdirSync(pluginDir(), { recursive: true });
    fs.writeFileSync(path.join(pluginDir(), 'keep.txt'), 'x');
    const code = await run(['preview-create', D, P, '{"description":"A widget"}']);
    expect(code).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/folder/);
    expect(cliCalls).toHaveLength(0);
  });

  test('blocks when the prod code already exists on the server', async () => {
    state.docs[P] = doc(P);
    expect(await run(['preview-create', D, P, '{"description":"A widget"}'])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(new RegExp(`'${P}' already exists`));
  });

  test('blocks when the dev code already exists on the server', async () => {
    state.docs[`${P}-dev`] = doc(`${P}-dev`);
    expect(await run(['preview-create', D, P, '{"description":"A widget"}'])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/-dev' already exists/);
  });

  test('rejects an invalid prefix as a usage error before any request', async () => {
    expect(await run(['preview-create', D, 'My Plugin', '{"description":"x"}'])).toBe(2);
    expect(calls).toHaveLength(0);
  });

  test('returns both codes it would create, the description, a stop rule and a version', async () => {
    expect(await run(['preview-create', D, P, '{"description":"A widget"}'])).toBe(0);
    expect(json()).toMatchObject({ ok: true, blockers: [], creates: [`${P}-dev`, P], description: 'A widget' });
    expect(json().nextStep).toMatch(/STOP HERE/);
    expect(json().version).toMatch(/^[a-f0-9]{12}$/);
  });

  test('blocks when the account folder has no git repo (the CLI would stop to ask for one)', async () => {
    fs.rmSync(path.join(rootDir, 'accounts', D, '.git'), { recursive: true });
    expect(await run(['preview-create', D, P, '{"description":"A widget"}'])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/git/);
  });
});

describe('create', () => {
  async function previewVersion() {
    await run(['preview-create', D, P, '{"description":"A widget"}']);
    const v = json().version;
    out = '';
    return v;
  }

  test('refuses without --confirmed', async () => {
    const v = await previewVersion();
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', v])).toBe(2);
    expect(cliCalls).toHaveLength(0);
  });

  test('refuses a stale version', async () => {
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', '000000000000', '--confirmed'])).toBe(3);
    expect(cliCalls).toHaveLength(0);
  });

  test('runs the CLI with every flag, --no-git and never --apikey, then reads both docs back', async () => {
    const v = await previewVersion();
    state.onCli = () => { state.docs[P] = doc(P); state.docs[`${P}-dev`] = doc(`${P}-dev`); };
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', v, '--confirmed'])).toBe(0);
    expect(cliCalls).toEqual([['plugin', 'create', '--domain', D, '--prefix', P, '--description=A widget', '--no-git']]);
    expect(json().created.map((d) => d.pluginCode)).toEqual([`${P}-dev`, P]);
  });

  test('turns both new records off, because the CLI creates them active and empty', async () => {
    const v = await previewVersion();
    state.onCli = () => { state.docs[P] = doc(P, { package: null }); state.docs[`${P}-dev`] = doc(`${P}-dev`, { package: null }); };
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', v, '--confirmed'])).toBe(0);
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches.map((c) => [c.path, c.body])).toEqual([
      [`/v2/plugin/${P}-dev`, { active: false }],
      [`/v2/plugin/${P}`, { active: false }],
    ]);
    expect(json().created.every((d) => d.active === false)).toBe(true);
  });

  test('a description cannot smuggle flags into the CLI', async () => {
    const evil = '--repo=$(touch /tmp/pwned) --apikey=XYZ';
    await run(['preview-create', D, P, JSON.stringify({ description: evil })]);
    const v = json().version;
    out = '';
    state.onCli = () => { state.docs[P] = doc(P); state.docs[`${P}-dev`] = doc(`${P}-dev`); };
    await run(['create', D, P, JSON.stringify({ description: evil }), '--version', v, '--confirmed']);
    const args = cliCalls[0];
    expect(args.filter((a) => a.startsWith('--description'))).toEqual([`--description=${evil}`]);
    expect(args.some((a) => a.startsWith('--repo') || a.startsWith('--apikey'))).toBe(false);
  });

  test('refuses --profile, because the CLI always writes with profile.json', async () => {
    const v = await previewVersion();
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', v, '--confirmed', '--profile', 'other'])).toBe(2);
    expect(cliCalls).toHaveLength(0);
  });

  test('fails when the CLI says it worked but the docs are not on the server', async () => {
    const v = await previewVersion();
    expect(await run(['create', D, P, '{"description":"A widget"}', '--version', v, '--confirmed'])).toBe(1);
  });
});

describe('preview-publish', () => {
  test('blocks when the bundle the server expects is missing', async () => {
    writeLocalPlugin({ bundle: false });
    expect(await run(['preview-publish', D, P])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(new RegExp(`dist/${P}.js`));
  });

  test('blocks when no containerId matches the code (blank in published proposals)', async () => {
    writeLocalPlugin({ containerId: 'example-plugin' });
    state.docs[P] = doc(P);
    expect(await run(['preview-publish', D, P])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/containerId/);
  });

  test('goes live when the prod record is active but has never had a package', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P, { package: null });
    expect(await run(['preview-publish', D, P])).toBe(0);
    expect(json().goesLive).toBe(true);
    expect(json().nextStep).toMatch(/STOP HERE/);
  });

  test('lists the fields that change and whether it goes live', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P, { active: false });
    expect(await run(['preview-publish', D, P])).toBe(0);
    const r = json();
    expect(r.fields.version).toEqual(['1.0.0', '1.2.0']);
    expect(r.goesLive).toBe(true);
    expect(r.version).toMatch(/^[a-f0-9]{12}$/);
  });
});

describe('publish', () => {
  async function previewVersion() {
    await run(['preview-publish', D, P]);
    const v = json().version;
    out = '';
    return v;
  }

  const localBundle = () => fs.readFileSync(path.join(pluginDir(), 'dist', `${P}.js`), 'utf8');

  test('exits 1 when the CLI prints [DONE] but the live bundle is not the build', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    state.liveBundle = 'old bundle';
    const v = await previewVersion();
    state.onCli = () => { state.docs[P] = doc(P, { version: '1.2.0', updatedAt: 'T2' }); };
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(1);
    expect(err + out).toMatch(/bundle/);
  });

  test('succeeds when the server keeps the package id but serves the new bundle', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    const v = await previewVersion();
    state.onCli = () => {
      state.docs[P] = doc(P, { version: '1.2.0', updatedAt: 'T2' });
      state.liveBundle = localBundle();
    };
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(0);
    expect(cliCalls).toEqual([['plugin', 'prod', '--domain', D, '--prefix', P]]);
    expect(json().published).toMatchObject({ pluginCode: P, version: '1.2.0', package: PKG_OLD, bundleMatchesBuild: true });
    const pubCall = calls.find((c) => c.path.startsWith('/plugins/'));
    expect(pubCall.auth).toBe(false);
  });

  test('exits 1 naming the field when the CLI output shows a failed update', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    const v = await previewVersion();
    state.cliOutput = `[SCHEMA] ok\n\u274c Failed to update optionsSchema for ${P}: 400 Bad Request\n[DONE] published`;
    state.onCli = () => {
      state.docs[P] = doc(P, { version: '1.2.0', updatedAt: 'T2' });
      state.liveBundle = localBundle();
    };
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(1);
    expect(err).toMatch(/optionsSchema/);
  });

  test('refuses --profile on publish', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    expect(await run(['publish', D, P, '--version', 'x', '--confirmed', '--profile', 'other'])).toBe(2);
    expect(cliCalls).toHaveLength(0);
  });

  test('exits 3 when the live plugin changed since the preview', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    const v = await previewVersion();
    state.docs[P] = doc(P, { updatedAt: 'T9' });
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(3);
    expect(cliCalls).toHaveLength(0);
  });

  test('needs --go-live when the prod plugin is inactive', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P, { active: false });
    const v = await previewVersion();
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(2);
    expect(cliCalls).toHaveLength(0);
  });

  test('needs --go-live when the prod plugin does not exist yet', async () => {
    writeLocalPlugin();
    const v = await previewVersion();
    expect(await run(['publish', D, P, '--version', v, '--confirmed'])).toBe(2);
  });
});

describe('status', () => {
  test('shows only whitelisted fields and never the key', async () => {
    writeLocalPlugin();
    state.docs[P] = doc(P);
    expect(await run(['status', D, P])).toBe(0);
    expect(out).not.toContain(KEY);
    expect(out).not.toContain('must not leak');
    expect(out).not.toContain('createdBy');
    expect(json()).toMatchObject({ prefix: P, local: { exists: true, hasBundle: true, version: '1.2.0' }, dev: null });
    expect(json().prod).toMatchObject({ pluginCode: P, active: true, hasOptionsSchema: true });
  });
});

describe('plugin template', () => {
  const tpl = path.join(__dirname, '..', 'templates', 'plugin');

  test('containerId follows the plugin code, so published proposals find the component', () => {
    const index = fs.readFileSync(path.join(tpl, 'src', 'index.tsx'), 'utf8');
    expect(index).not.toMatch(/containerId:\s*["']example-plugin["']/);
    expect(index).toMatch(/containerId:\s*`\$\{__PLUGIN_CODE__\}-plugin`/);
  });

  test('vite defines __PLUGIN_CODE__ from package.json name', () => {
    const vite = fs.readFileSync(path.join(tpl, 'vite.config.js'), 'utf8');
    expect(vite).toMatch(/__PLUGIN_CODE__:\s*JSON\.stringify\(pluginCode\)/);
  });
});
