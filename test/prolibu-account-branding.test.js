/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const branding = require('../.claude/skills/prolibu-account-branding/scripts/branding');

const D = 'dev99.example.com';
const KEY = 'k'.repeat(64);
const ME = 'a'.repeat(24);
const OLD_LOGO = 'b'.repeat(24);
const OLD_FAV = 'c'.repeat(24);
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

let rootDir;
let out;
let err;
let calls;
let state;
let nextId;

// The appearance part of the live preference schema (GET /v2/user/me → modelSchemas.Preference).
const SCHEMA = {
  general: {
    appearance: {
      primaryColor: { type: 'string', default: '#3e82f7' },
      logo: { type: 'objectid', ref: 'File' },
      wallpaper: { type: 'objectid', ref: 'File' },
      favicon: { type: 'objectid', ref: 'File', maxBytes: 2097152 },
      faviconVersion: { type: 'string', hidden: true },
      fontFamily: { type: 'string', required: true },
    },
  },
};

const respond = (status, body) => ({ status, text: async () => JSON.stringify(body) });
const newId = () => { nextId += 1; return String(nextId).padStart(24, 'e'); };

function fileDoc(id) {
  const f = state.files[id];
  return f ? { _id: id, ...f } : null;
}

// Shaped after the verified server: /v2/preference/read answers {preference} with the file refs
// populated; /v2/preference/write takes dotted keys; a favicon write regenerates faviconVersion.
async function fakeFetch(url, init) {
  const u = new URL(url);
  const call = { method: init.method, path: u.pathname, query: Object.fromEntries(u.searchParams) };
  calls.push(call);
  if (u.pathname === '/v2/user/me') return respond(200, { profile: { _id: ME, isAdmin: state.isAdmin }, modelSchemas: state.isAdmin ? { Preference: SCHEMA } : {} });
  if (u.pathname === '/v2/preference/read') {
    const a = state.appearance;
    return respond(200, {
      preference: {
        general: {
          appearance: {
            ...a, logo: a.logo ? fileDoc(a.logo) : undefined, favicon: a.favicon ? fileDoc(a.favicon) : undefined, wallpaper: a.wallpaper ? fileDoc(a.wallpaper) : undefined,
          },
        },
        security: { secretThing: 'must not be needed' },
        modules: { tools: { cloudDrive: { advancedSecurity: state.advancedSecurity || { enabled: false } } } },
      },
    });
  }
  if (u.pathname === '/v2/preference/write' && init.method === 'PATCH') {
    const body = JSON.parse(init.body);
    call.body = body;
    for (const [k, v] of Object.entries(body)) {
      const key = k.replace('general.appearance.', '');
      if (state.ignore && state.ignore.includes(key)) continue;
      state.appearance[key] = v;
      // The server stores the source file's sha256 as faviconVersion.
      if (key === 'favicon') state.appearance.faviconVersion = v ? (state.files[v].sha256 || `v-${v}`) : null;
    }
    state.appearance.faviconBaseUrl = state.appearance.favicon ? 'https://cdn.example/fav' : null;
    return respond(200, {});
  }
  if (u.pathname === '/v2/file' && init.method === 'GET') {
    const xq = JSON.parse(u.searchParams.get('xquery'));
    const fp = xq.$and[1].filePath;
    const hit = Object.entries(state.files).find(([, f]) => f.filePath === fp);
    return respond(200, { data: hit ? [{ _id: hit[0], ...hit[1] }] : [] });
  }
  if (u.pathname === '/v2/file' && init.method === 'POST') {
    const blob = init.body.get('file');
    const size = (await blob.arrayBuffer()).byteLength;
    const id = newId();
    state.files[id] = { filePath: u.searchParams.get('filePath'), isPublic: u.searchParams.get('isPublic') === 'true', size };
    call.upload = { filePath: u.searchParams.get('filePath'), isPublic: u.searchParams.get('isPublic'), size, auth: Boolean(init.headers.Authorization) };
    return respond(200, { _id: id });
  }
  const fm = u.pathname.match(/^\/v2\/file\/([a-f0-9]{24})$/);
  if (fm && init.method === 'GET') return fileDoc(fm[1]) ? respond(200, fileDoc(fm[1])) : respond(404, { error: 'Not found' });
  return respond(404, { error: `unexpected ${init.method} ${u.pathname}` });
}

// Stands in for headless Chrome: returns a real 1x1 PNG with the size the job asked for.
async function fakeRaster(job) {
  const height = job.mode === 'square' ? job.size : job.height || 900;
  const width = job.mode === 'square' ? job.size : job.mode === 'photo' ? 1600 : height * 4;
  return { dataUrl: `data:image/png;base64,${PNG_1PX}`, width, height, sourceWidth: 400, sourceHeight: 100, trimmed: { left: 10, top: 0, right: 10, bottom: 0 } };
}

function writeKit(brand) {
  const dir = path.join(rootDir, 'accounts', D, 'assets');
  fs.mkdirSync(path.join(dir, 'logos'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'logos', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><rect width="400" height="100"/></svg>');
  fs.writeFileSync(path.join(dir, 'logos', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle r="30" cx="32" cy="32"/></svg>');
  fs.writeFileSync(path.join(dir, 'brand.json'), JSON.stringify({
    name: 'Acme',
    colors: [{ name: 'Acme Blue', hex: '#1B4F9C', role: 'primary' }],
    fonts: [{ family: 'Montserrat', role: 'body', webfont: 'https://fonts.googleapis.com/css2?family=Montserrat' }],
    logos: [{ file: 'assets/logos/logo.svg', variant: 'primary' }, { file: 'assets/logos/icon.svg', variant: 'icon' }],
    ...brand,
  }));
}

const run = (argv) => branding.main(argv, {
  rootDir,
  fetchImpl: fakeFetch,
  raster: fakeRaster,
  stdout: { write: (s) => { out += s; } },
  stderr: { write: (s) => { err += s; } },
});
const writes = () => calls.filter((c) => c.method !== 'GET');
const json = () => JSON.parse(out);

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'branding-'));
  fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  out = '';
  err = '';
  calls = [];
  nextId = 0;
  state = {
    isAdmin: true,
    appearance: { primaryColor: '#3e82f7', fontFamily: 'Roboto', logo: OLD_LOGO, favicon: OLD_FAV, faviconVersion: 'old-fav', faviconBaseUrl: 'https://cdn.example/fav' },
    files: {
      [OLD_LOGO]: { filePath: 'preference/logo/old.svg', isPublic: true, size: 10, sha256: 'old-logo' },
      [OLD_FAV]: { filePath: 'favicon/old.png', isPublic: true, size: 10, sha256: 'old-fav' },
    },
  };
});

afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

describe('prolibu-account-branding', () => {
  test('without a kit it hands off to prolibu-brand-assets and calls nothing', async () => {
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(json().nextStep).toMatch(/prolibu-brand-assets/);
    expect(calls).toEqual([]);
  });

  test('plan previews and writes nothing on the account, but saves a backup and the prepared files', async () => {
    writeKit();
    expect(await run(['plan', '--domain', D])).toBe(0);
    const r = json();
    expect(writes()).toEqual([]);
    expect(r.changes.map((c) => c.key).sort()).toEqual(['general.appearance.favicon', 'general.appearance.fontFamily', 'general.appearance.logo', 'general.appearance.primaryColor']);
    expect(r.changes.find((c) => c.key.endsWith('primaryColor')).after).toBe('#1b4f9c');
    expect(r.prepared.logo.height).toBe(branding.LOGO_HEIGHT_PX);
    expect(r.prepared.favicon).toMatchObject({ width: 512, height: 512 });
    expect(r.nextStep).toMatch(/STOP HERE/);
    const backup = JSON.parse(fs.readFileSync(path.join(rootDir, r.backup), 'utf8'));
    expect(backup.values).toMatchObject({ primaryColor: '#3e82f7', fontFamily: 'Roboto', logo: OLD_LOGO, favicon: OLD_FAV });
    expect(JSON.stringify(backup)).not.toContain(KEY);
    expect(out).not.toContain(KEY);
  });

  test('the favicon is skipped when the account\'s upload rules do not allow icons', async () => {
    writeKit();
    state.advancedSecurity = { enabled: true, allowedMimeTypes: ['image/png', 'image/jpeg'] };
    expect(await run(['plan', '--domain', D])).toBe(0);
    const r = json();
    expect(r.changes.map((c) => c.key)).not.toContain('general.appearance.favicon');
    expect(r.warnings.join(' ')).toMatch(/favicon is left as it is/);
  });

  test('a non-admin key is refused before anything is read or written', async () => {
    writeKit();
    state.isAdmin = false;
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(err).toMatch(/not an admin/);
    expect(calls.map((c) => c.path)).toEqual(['/v2/user/me']);
  });

  test('keys outside general.appearance in brand.json are refused', async () => {
    writeKit({ appearance: { openSuiteV2: true, primaryColor: '#000000' } });
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/openSuiteV2/);
    expect(writes()).toEqual([]);
  });

  test('a logo outside the kit or given as a URL is refused (no fetching)', async () => {
    writeKit({ appearance: { logo: 'https://evil.example/logo.png' } });
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/not a file of the local kit/);
    writeKit({ appearance: { logo: 'profile.json' } });
    out = '';
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/outside the curated kit|not an SVG/);
    expect(calls.some((c) => !c.path.startsWith('/v2/'))).toBe(false);
  });

  test('a color that is not a hex is refused', async () => {
    writeKit({ colors: [{ hex: 'red;}body{x', role: 'primary' }] });
    expect(await run(['plan', '--domain', D])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/6-digit hex/);
  });

  test('apply refuses without --confirmed or with another version', async () => {
    writeKit();
    await run(['plan', '--domain', D]);
    const { version } = json();
    expect(await run(['apply', '--domain', D, '--version', version])).toBe(2);
    expect(await run(['apply', '--domain', D, '--version', 'other', '--confirmed'])).toBe(3);
    expect(writes()).toEqual([]);
  });

  test('apply uploads public files, writes only the allowed dotted keys and reads them back', async () => {
    writeKit();
    await run(['plan', '--domain', D]);
    const { version } = json();
    out = '';
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(0);
    const r = json();
    expect(r.saved).toBe(true);
    expect(r.faviconGenerated).toBe(true);
    const uploads = calls.filter((c) => c.upload).map((c) => c.upload);
    expect(uploads).toHaveLength(2);
    expect(uploads.every((x) => x.isPublic === 'true' && /^branding\/(logo|favicon)-[a-f0-9]{12}\.png$/.test(x.filePath))).toBe(true);
    const patch = calls.find((c) => c.path === '/v2/preference/write').body;
    expect(Object.keys(patch).every((k) => /^general\.appearance\.(primaryColor|fontFamily|logo|favicon|wallpaper)$/.test(k))).toBe(true);
    expect(patch['general.appearance.primaryColor']).toBe('#1b4f9c');
    expect(state.appearance.logo).not.toBe(OLD_LOGO);
    expect(r.undo).toMatch(/restore --domain/);
  });

  test('a value that does not read back as sent is reported and exits 1', async () => {
    writeKit();
    await run(['plan', '--domain', D]);
    const { version } = json();
    state.ignore = ['primaryColor'];
    out = '';
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(1);
    expect(json().problems.join(' ')).toMatch(/primaryColor reads back/);
  });

  test('apply is blocked when the appearance changed after the plan', async () => {
    writeKit();
    await run(['plan', '--domain', D]);
    const { version } = json();
    state.appearance.primaryColor = '#ff0000';
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(3);
    expect(err).toMatch(/changed since the plan/);
    expect(writes()).toEqual([]);
  });

  test('restore previews, then puts the backed-up values and file ids back', async () => {
    writeKit();
    await run(['plan', '--domain', D]);
    const { version, backup } = json();
    out = '';
    await run(['apply', '--domain', D, '--version', version, '--confirmed']);
    const before = writes().length;
    out = '';
    expect(await run(['restore', '--domain', D, '--backup', backup])).toBe(0);
    const preview = json();
    expect(writes().length).toBe(before);
    expect(preview.changes.length).toBe(4);
    out = '';
    expect(await run(['restore', '--domain', D, '--backup', backup, '--version', preview.version, '--confirmed'])).toBe(0);
    expect(json().saved).toBe(true);
    expect(state.appearance).toMatchObject({ primaryColor: '#3e82f7', fontFamily: 'Roboto', logo: OLD_LOGO, favicon: OLD_FAV });
  });

  test('restore refuses a backup with keys outside the allowlist, or from outside _applied/', async () => {
    writeKit();
    const dir = path.join(rootDir, 'accounts', D, '.prolibu-backups');
    fs.mkdirSync(dir, { recursive: true });
    const bad = path.join(dir, 'appearance-account-x.json');
    fs.writeFileSync(bad, JSON.stringify({ kind: 'prolibu-account-branding-backup', domain: D, target: { kind: 'account' }, values: { primaryColor: '#000000', 'security.mfa': false } }));
    expect(await run(['restore', '--domain', D, '--backup', path.relative(rootDir, bad)])).toBe(3);
    expect(err).toMatch(/outside the allowed appearance keys/);
    const elsewhere = path.join(rootDir, 'accounts', D, 'appearance-account-y.json');
    fs.writeFileSync(elsewhere, '{}');
    expect(await run(['restore', '--domain', D, '--backup', path.relative(rootDir, elsewhere)])).toBe(2);
    expect(writes()).toEqual([]);
  });

  test('a font outside the platform list warns, and helpers detect types by content', () => {
    expect(branding.fontCheck({ family: 'Montserrat' })).toBeNull();
    expect(branding.fontCheck({ family: 'Brand Sans' })).toMatch(/not in the platform's font list/);
    expect(branding.sniffMime(Buffer.from(PNG_1PX, 'base64'))).toBe('image/png');
    expect(branding.sniffMime(Buffer.from('<svg viewBox="0 0 10 5"></svg>'))).toBe('image/svg+xml');
    expect(branding.sniffMime(Buffer.from('{"apiKey":"x"}'))).toBeNull();
    expect(branding.svgSize('<svg viewBox="0 0 400 100">')).toEqual({ width: 400, height: 100 });
    expect(branding.contrastWithWhite('#ffffff')).toBeCloseTo(1);
  });
});
