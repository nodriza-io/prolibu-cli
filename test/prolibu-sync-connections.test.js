/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sync = require('../.claude/skills/prolibu-sync-connections/scripts/sync');

const D = 'dev99.example.com';
const KEY = ['test', 'key', 'for', 'sync'].join('-');
const ID = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const BOOK = 'c'.repeat(24);
const SECRET = 'do-not-print';

let rootDir;
let out;
let err;
let calls;
let routes;

const connector = (over = {}) => ({
  key: 'shop',
  label: 'Shop',
  capabilities: { objects: { Product: ['inbound'], Deal: ['inbound', 'outbound'] }, credential: { required: true } },
  objectFeatures: { Product: { pricebook: true, onlyActive: false }, Deal: {} },
  ...over,
});

const mapping = (prolibuField, externalField, over = {}) => ({
  objectType: 'Product', prolibuField, externalField, direction: 'inbound', transform: 'none', ...over,
});

const connection = (over = {}) => ({
  _id: ID,
  connectionName: 'Store',
  connector: 'shop',
  scope: 'account',
  active: true,
  autoReconcile: true,
  instanceId: 'store-1',
  credential: { _id: OTHER, secret: SECRET },
  permissions: { objects: { Product: { read: true, raw: SECRET } }, at: '2026-01-01', scopes: [SECRET] },
  objects: [{
    objectType: 'Product', direction: 'inbound', active: true, pricebook: BOOK, note: SECRET,
  }],
  fieldMappings: [mapping('productName', 'name')],
  stageMappings: [],
  syncState: { cursor: SECRET },
  ...over,
});

const respond = (status, body) => ({ status, text: async () => JSON.stringify(body) });

async function fakeFetch(url, init) {
  const u = new URL(url);
  calls.push({ method: init.method, path: u.pathname, query: Object.fromEntries(u.searchParams) });
  const answer = routes[u.pathname];
  if (!answer) return respond(404, { error: 'Not found' });
  return Array.isArray(answer) ? respond(...answer) : respond(200, answer);
}

const run = (...argv) => sync.main(argv, {
  rootDir,
  fetchImpl: fakeFetch,
  stdout: { write: (s) => { out += s; } },
  stderr: { write: (s) => { err += s; } },
});
const json = () => JSON.parse(out);
const codes = () => json().findings.map((f) => f.code);
const setConnection = (over) => { routes[`/v2/syncconnection/${ID}`] = connection(over); };

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-connections-'));
  fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  out = '';
  err = '';
  calls = [];
  routes = {
    '/v2/syncconnection/connectors': { connectors: [connector(), { key: 'fake', label: 'Fake' }] },
    '/v2/user/preferences': { integrations: { sync: { enabled: true, enabledEntities: [] }, other: SECRET } },
    '/v2/syncconnection': { pagination: { count: 1 }, data: [connection()] },
    [`/v2/syncconnection/${ID}`]: connection(),
    [`/v2/syncconnection/fields/${ID}`]: {
      objects: {
        Product: {
          prolibu: [{ name: 'productName' }, { name: 'files' }],
          external: { fields: [{ name: 'name', label: 'Name' }, { name: 'image_urls', label: 'Images' }] },
        },
      },
    },
    '/v2/syncconnection/queue-status': { jobs: [], imports: [] },
  };
});

afterEach(() => { fs.rmSync(rootDir, { recursive: true, force: true }); });

describe('requests', () => {
  test('every command sends only GET, to the known read routes', async () => {
    routes[`/v2/syncconnection/stages/${ID}/Deal`] = { pipelines: [] };
    const commands = [['connectors', D], ['list', D], ['show', D, ID], ['review', D, ID], ['review', D, ID, '--live'],
      ['fields', D, ID, 'Product'], ['stages', D, ID], ['activity', D, '--connection', ID]];
    for (const argv of commands) expect(await run(...argv)).toBe(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    const allowed = new Set([...Object.keys(routes)]);
    expect(calls.filter((c) => !allowed.has(c.path))).toEqual([]);
  });

  test('a review without --live does not read the external system', async () => {
    expect(await run('review', D, ID)).toBe(0);
    expect(calls.some((c) => /\/(fields|stages)\//.test(c.path))).toBe(false);
  });

  test.each([
    [['show', D, 'nope']], [['fields', D, ID, 'Invoice']], [['stages', D, ID, 'Product']],
    [['activity', D, '--limit', '101']], [['activity', D, '--connection', 'x']], [['list', D, '--live']],
    [['test', D, ID]], [['constructor', D]], [['list', D, '--apply']], [['list']],
    [['list', D, '--profile', '../other']],
  ])('usage errors send nothing: %j', async (argv) => {
    expect(await run(...argv)).toBe(2);
    expect(calls).toEqual([]);
  });

  test('a 403 asks for an administrator and is not retried', async () => {
    routes['/v2/syncconnection'] = [403, { error: 'Forbidden' }];
    expect(await run('list', D)).toBe(1);
    expect(err).toMatch(/administrator/);
    expect(calls).toHaveLength(1);
  });

  test('stages falls back to the older read only on a 404', async () => {
    routes['/v2/syncconnection/stages'] = { pipelines: [{ pipelineId: 'p', stages: [{ id: 's', label: 'New', secret: SECRET }] }] };
    expect(await run('stages', D, ID, 'Deal')).toBe(0);
    expect(calls[1].query).toEqual({ connectionId: ID, objectType: 'Deal' });
    expect(json().pipelines[0].stages).toEqual([{ id: 's', label: 'New' }]);
    calls = [];
    routes[`/v2/syncconnection/stages/${ID}/Deal`] = [500, { error: 'boom' }];
    expect(await run('stages', D, ID, 'Deal')).toBe(1);
    expect(calls).toHaveLength(1);
  });
});

describe('output', () => {
  test('never prints credentials, constants, extra fields or the API key', async () => {
    setConnection({ connectionName: `Store ${KEY}`, fieldMappings: [mapping('productName', 'name', { constant: SECRET })] });
    expect(await run('show', D, ID)).toBe(0);
    expect(await run('list', D)).toBe(0);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(OTHER);
    expect(out).toContain('"hasCredential": true');
    expect(out).toContain('"hasConstant": true');
  });

  test('connectors hides the test connector and unrelated preferences', async () => {
    expect(await run('connectors', D)).toBe(0);
    expect(json().connectors.map((c) => c.key)).toEqual(['shop']);
    expect(out).not.toContain(SECRET);
  });

  test('error texts lose e-mails, links and keys', () => {
    const token = 'x'.repeat(40);
    const mail = ['ana', 'example.com'].join('@');
    const text = sync.clean(`Bad ${mail} https://store.example.com/a?k=1 token=abc ${token} Bearer zzz ck_1a2b`);
    [mail, 'store.example.com', 'abc', token, 'zzz', 'ck_1a2b'].forEach((v) => expect(text).not.toContain(v));
    expect(text).toMatch(/^Bad /);
  });

  test('fields filters, caps the list and warns about keys that lose accents', async () => {
    const fields = Array.from({ length: 70 }, (_, i) => ({ name: `f${i}`, sample: SECRET }));
    fields.push({ name: 'spec.Garantía', label: 'Garantía', customField: { key: 'Garantía' } });
    routes[`/v2/syncconnection/fields/${ID}`] = { objects: { Product: { external: { fields } } } };
    expect(await run('fields', D, ID, 'Product')).toBe(0);
    expect(json()).toMatchObject({ total: 71, shown: 60 });
    expect(json().fields).toHaveLength(60);
    expect(out).not.toContain(SECRET);
    out = '';
    expect(await run('fields', D, ID, 'Product', '--custom')).toBe(0);
    expect(json().fields).toEqual([expect.objectContaining({ suggestedKey: 'garantA', keyWarning: expect.any(String) })]);
    out = '';
    expect(await run('fields', D, ID, 'Product', '--search', 'F69')).toBe(0);
    expect(json().fields.map((f) => f.name)).toEqual(['f69']);
  });

  test.each([
    ['Firmeza', 'firmeza'], ['Fabricado por', 'fabricadoPor'], ['2 años', 'f2AOs'], ['precioBase', 'precioBase'], ['New', 'newField'],
  ])('custom field key of %s', (name, key) => {
    expect(sync.customFieldKey(name)).toBe(key);
  });
});

describe('review', () => {
  test('a complete setup has no problems or warnings', async () => {
    expect(await run('review', D, ID, '--live')).toBe(0);
    expect(json()).toMatchObject({ live: true, summary: { problems: 0, warnings: 0 } });
  });

  test.each([
    ['CONNECTION_OFF', { active: false }],
    ['NO_CREDENTIAL', { credential: null }],
    ['CONNECTOR_MISSING', { connector: 'unknown' }],
    ['NO_ACTIVE_OBJECTS', { objects: [{ objectType: 'Product', direction: 'inbound', active: false }] }],
    ['NO_DIRECTION', { objects: [{ objectType: 'Product' }] }],
    ['DIRECTION_NOT_SUPPORTED', { objects: [{ objectType: 'Product', direction: 'bidirectional', pricebook: BOOK }] }],
    ['NO_PERMISSION', { permissions: { objects: { Product: { read: false } } } }],
    ['PERMISSIONS_UNKNOWN', { permissions: null }],
    ['NO_FIELD_MAPPING', { fieldMappings: [mapping('productName', 'name', { direction: 'outbound' })] }],
    ['NO_PRICEBOOK', { objects: [{ objectType: 'Product', direction: 'inbound' }] }],
    ['PRICE_ROW_WITHOUT_PRICEBOOK', { objects: [{ objectType: 'Product', direction: 'inbound', pricebook: BOOK, pricebooks: [{ source: 'sale', field: 'sale' }] }] }],
    ['PRICE_ROW_WITHOUT_FIELD', { objects: [{ objectType: 'Product', direction: 'inbound', pricebooks: [{ source: 'sale', pricebook: BOOK }] }] }],
    ['ONLY_ACTIVE_NO_EFFECT', { objects: [{ objectType: 'Product', direction: 'inbound', pricebook: BOOK, onlyActive: true }] }],
    ['DELETES_ON', { objects: [{ objectType: 'Product', direction: 'inbound', pricebook: BOOK, syncDeletes: true }] }],
    ['DUPLICATE_OBJECT', { objects: [{ objectType: 'Product', direction: 'inbound', pricebook: BOOK }, { objectType: 'Product', direction: 'off' }] }],
    ['AUTO_RECONCILE_OFF', { autoReconcile: false }],
  ])('%s', async (code, over) => {
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).not.toContain(code);
    out = '';
    setConnection(over);
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).toContain(code);
  });

  test('missing permissions are unknown, never denied', async () => {
    setConnection({ permissions: { objects: {} } });
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).not.toContain('NO_PERMISSION');
  });

  test.each([
    ['SYNC_OFF', { enabled: false }], ['OBJECT_NOT_ENABLED', { enabled: true, enabledEntities: ['Deal'] }], ['SYNC_SWITCH_UNKNOWN', undefined],
  ])('account switch: %s', async (code, value) => {
    routes['/v2/user/preferences'] = { integrations: { sync: value } };
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).toContain(code);
  });

  test('stages: none paired, and one external stage for two Prolibu stages', async () => {
    const base = {
      objects: [{ objectType: 'Deal', direction: 'bidirectional' }],
      fieldMappings: [{
        objectType: 'Deal', prolibuField: 'stage', externalField: 'dealstage', direction: 'bidirectional', transform: 'stageRef',
      }],
    };
    setConnection(base);
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).toEqual(expect.arrayContaining(['NO_STAGE_MAPPING', 'WRITES_OUTSIDE']));
    out = '';
    const pair = (stage) => ({
      objectType: 'Deal', prolibuPipeline: 'Deal.stage', stage, externalPipeline: 'p', externalStage: 's',
    });
    setConnection({ ...base, stageMappings: [pair(ID), pair(OTHER)] });
    expect(await run('review', D, ID)).toBe(0);
    expect(codes()).toContain('AMBIGUOUS_STAGE');
    expect(codes()).not.toContain('NO_STAGE_MAPPING');
  });

  test('--live checks names: paths under a field are known, sampled names are only notes', async () => {
    setConnection({
      fieldMappings: [mapping('productName', 'name'), mapping('files.galleryUrls', 'image_urls.0'),
        mapping('productName', 'images.0.src'), mapping('wrong', 'name'), mapping('productName', 'spec.Color')],
    });
    expect(await run('review', D, ID, '--live')).toBe(0);
    const named = json().findings.filter((f) => /FIELD|SAMPLE/.test(f.code)).map((f) => [f.level, f.code, f.message.match(/"([^"]+)"/)[1]]);
    expect(named).toEqual([
      ['warning', 'UNKNOWN_EXTERNAL_FIELD', 'images.0.src'],
      ['warning', 'UNKNOWN_PROLIBU_FIELD', 'wrong'],
      ['note', 'NOT_IN_SAMPLE', 'spec.Color'],
    ]);
  });

  test('--live keeps the rest of the review when the fields cannot be read', async () => {
    routes[`/v2/syncconnection/fields/${ID}`] = [500, { error: `failed token=${SECRET}` }];
    setConnection({ active: false });
    expect(await run('review', D, ID, '--live')).toBe(0);
    expect(json().live).toBe(false);
    expect(codes()).toEqual(expect.arrayContaining(['CONNECTION_OFF', 'LIVE_FIELDS_FAILED']));
    expect(out).not.toContain(SECRET);
  });
});

describe('activity', () => {
  const job = (over = {}) => ({
    state: 'completed', finishedOn: 1700000000000, data: { connectionId: ID, connector: 'shop', kind: 'inbound', modelName: 'Product', payload: SECRET }, ...over,
  });

  test('groups errors, sees rejected records in completed jobs and hides raw data', async () => {
    const rejected = job({ returnvalue: { skipped: 'rejected-by-model', reason: 'Duplicated code', detail: SECRET } });
    routes['/v2/syncconnection/queue-status'] = {
      jobs: [rejected, rejected, job({ returnvalue: { skipped: 'unchanged', raw: SECRET } }),
        job({ state: 'failed', failedReason: `no access token=${SECRET}`, stacktrace: [SECRET] }), job({ returnvalue: { updated: true } })],
      imports: [{ connectionId: ID, objectType: 'Product', state: 'done', created: 1, cursor: SECRET }],
    };
    expect(await run('activity', D)).toBe(0);
    const a = json();
    expect(a.outcomes).toEqual({
      rejected: 2, 'skipped: unchanged': 1, failed: 1, completed: 1,
    });
    expect(a.errors[0]).toMatchObject({ outcome: 'rejected', count: 2, message: 'Duplicated code' });
    expect(a.imports[0]).toMatchObject({ state: 'done', created: 1 });
    expect(out).not.toContain(SECRET);
  });

  test('--connection keeps only that connection, also by external account', async () => {
    routes['/v2/syncconnection/queue-status'] = {
      jobs: [job(), job({ data: { connectionId: OTHER, connector: 'shop' } }),
        job({ data: { connector: 'shop', instanceId: 'store-1' } }), job({ data: { connector: 'shop', instanceId: 'store-2' } }),
        job({ data: { connector: 'shop' } })],
      imports: [{ connectionId: ID, state: 'done' }, { connectionId: OTHER, state: 'done' }],
    };
    expect(await run('activity', D, '--connection', ID)).toBe(0);
    expect(json().jobsRead).toBe(2);
    expect(json().imports).toHaveLength(1);
  });

  test('an older version without import progress says so instead of showing none', async () => {
    routes['/v2/syncconnection/queue-status'] = { jobs: [] };
    expect(await run('activity', D)).toBe(0);
    expect(json().imports).toBeNull();
    expect(json().note).toMatch(/does not report import progress/);
    expect(json().note).toMatch(/does not mean that nothing synced/);
  });
});
